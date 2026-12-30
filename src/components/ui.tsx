import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ipc } from "../lib/ipc";
import { cacheAppIcon, iconReplies } from "../lib/cachedAppIcons";
import { Badge, type BadgeProps } from "./ui/badge";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogActions,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Card as UICard, CardHeader, CardTitle, CardTools } from "./ui/card";
import { ToggleChip, ToggleGroup } from "./ui/toggle-group";
import { Hint } from "./ui/tooltip";
import { useStore, type QuitRequest } from "../lib/store";
import { quitMessageKey } from "../lib/quit";
import { formatBytes, formatPercent, formatRate, cpuDisplay } from "../lib/format";
import { holdCeiling, niceCeiling, type HeldCeiling } from "../lib/spark";
import { seriesPaths, type BuiltSeries } from "../lib/series";
import {
  appLabel,
  appValue,
  canQuit,
  holdOrder,
  orderApps,
  rowSignature,
  serviceNote,
  visibleWindowTitles,
  type AppMetric,
} from "../lib/apps";
import { usePins } from "../lib/pins";
import { AppMenu, isMenuKey, menuTarget, type AppMenuTarget } from "./AppMenu";
import { IconFace } from "./icon-face";
import { iconTierFor, iconView, type AppIconReply, type IconTier } from "../lib/icons";
import type { UnitPrefs } from "../lib/format";
import { useI18n, type Translate } from "../i18n";
import type { Key } from "../i18n/en";
import type { AppInfo, Availability } from "../lib/types";
import { UNREADABLE_GROUP } from "../lib/types";

export { Monogram } from "./icon-face";

/**
 * The card every tab is built from. Its parts are the shadcn primitives in ./ui/card; this
 * is the short form the tabs use, because 36 call sites pass a title and an optional control
 * strip rather than composing the header themselves.
 */
export function Card({
  title,
  right,
  children,
  className,
  tone,
}: {
  title?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  tone?: string;
}) {
  return (
    <UICard className={className} tone={tone}>
      {(title || right) && (
        <CardHeader>
          {title && <CardTitle>{title}</CardTitle>}
          {right && <CardTools>{right}</CardTools>}
        </CardHeader>
      )}
      {children}
    </UICard>
  );
}

/**
 * A tab's sections, in the order the user saved and without the ones they hid. `parts` holds
 * every section the tab can draw, keyed by id; `order` (see visibleSections) picks and sequences
 * them. The tabs used to write the sections out in one fixed order behind "is it shown?", which
 * kept visibility and ignored the arrows in Settings.
 */
export function Sections({ order, parts }: { order: string[]; parts: Record<string, ReactNode> }) {
  return (
    <>
      {order.map((id) => (
        <Fragment key={id}>{parts[id]}</Fragment>
      ))}
    </>
  );
}

export function Stat({
  label,
  value,
  sub,
  color,
}: {
  label: string;
  value: string;
  sub?: string;
  color?: string;
}) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value num" style={color ? { color } : undefined}>
        {value}
      </span>
      {sub && <span className="stat-sub">{sub}</span>}
    </div>
  );
}

/**
 * A chart ceiling that rises at once and falls slowly (see `holdCeiling`). The rise is applied
 * in the same render that brings the peak, not one effect later: for that one frame the spike
 * used to be drawn flattened against the old ceiling.
 */
export function useHeldCeiling(observed: number, holdSamples = 6): number {
  const current = niceCeiling(observed);
  const [held, setHeld] = useState<HeldCeiling>(() => ({ ceiling: current, below: 0 }));

  useEffect(() => {
    setHeld((prev) => {
      const next = holdCeiling(prev, observed, holdSamples);
      return next.ceiling === prev.ceiling && next.below === prev.below ? prev : next;
    });
  }, [observed, holdSamples]);

  return Math.max(held.ceiling, current);
}

/**
 * The live chart: the last few minutes at one sample a second, so the samples are evenly
 * spaced and the index is the time axis. History has gaps and is drawn by HistoryPlot instead.
 *
 * `ceiling` fixes the top of the scale, which is right for a percentage: fitted to the data, an
 * idle machine's 3% filled the card. Without it the scale follows the data with a held ceiling.
 */
interface ChartProps {
  values: number[];
  ceiling?: number;
  color: string;
  variant?: "area" | "line" | "bars";
  height?: number;
  /**
   * What the chart shows, said to a screen reader instead of the drawing. The call sites name
   * the metric they draw; without a name every chart in the window is announced the same way,
   * which is no name at all.
   */
  label?: string;
}

/**
 * The name a chart is read out under. The call sites name the metric they draw; a chart that
 * was not named falls back to the dictionary's word for it.
 */
function chartName(t: Translate, label: string | undefined, key: Key): string {
  if (label) return label;
  return t(key);
}

/**
 * The samples arrive as a new array every second, so the array's identity says nothing; a flat
 * series (an idle disk, a GPU at zero) is the same drawing and is not drawn again.
 */
function sameChart(a: ChartProps, b: ChartProps): boolean {
  if (
    a.ceiling !== b.ceiling ||
    a.color !== b.color ||
    a.variant !== b.variant ||
    a.height !== b.height ||
    a.label !== b.label
  ) {
    return false;
  }
  if (a.values === b.values) return true;
  if (a.values.length !== b.values.length) return false;
  for (let i = 0; i < a.values.length; i++) if (a.values[i] !== b.values[i]) return false;
  return true;
}

/**
 * The line through the readings, curved through every point instead of joined with corners.
 *
 * The control points are Catmull-Rom: a point's tangent is the line between its neighbours, so
 * the curve passes exactly through every reading and only the joins between them round off.
 * They are held inside the plot, or a spike would bow out past its own card.
 */
function curvedLine(points: readonly [number, number][], height: number): string {
  const at = (point: [number, number]) => `${point[0].toFixed(1)},${point[1].toFixed(1)}`;
  const within = (y: number) => Math.min(height, Math.max(0, y));
  const [first] = points;
  let path = `M${at(first)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const previous = points[i - 1] ?? points[i];
    const current = points[i];
    const next = points[i + 1];
    const after = points[i + 2] ?? next;
    const from: [number, number] = [
      current[0] + (next[0] - previous[0]) / 6,
      within(current[1] + (next[1] - previous[1]) / 6),
    ];
    const to: [number, number] = [
      next[0] - (after[0] - current[0]) / 6,
      within(next[1] - (after[1] - current[1]) / 6),
    ];
    path += ` C${at(from)} ${at(to)} ${at(next)}`;
  }
  return path;
}

export const Chart = memo(function Chart({ values, ceiling, color, variant = "area", height = 56, label }: ChartProps) {
  const { t } = useI18n();
  const gradId = useId();
  const width = 240;
  const held = useHeldCeiling(values.length > 0 ? Math.max(...values) : 0);
  const top = ceiling ?? held;
  const name = chartName(t, label, variant === "line" ? "chart.sparkline" : "chart.generic");
  // No samples yet draws an empty chart, not a line along zero that nobody measured.
  if (values.length === 0) {
    return variant === "bars" ? (
      <div className="bars" style={{ height }} role="img" aria-label={name} />
    ) : (
      <svg
        className="chart"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={name}
        style={{ height }}
      />
    );
  }
  const normalized = values.map((v) => Math.min(1, Math.max(0, v / top)));

  if (variant === "bars") {
    return (
      <div className="bars" style={{ height }} role="img" aria-label={name}>
        {normalized.slice(-56).map((ratio, i) => (
          <span
            key={i}
            className="bar-segment"
            style={{ height: `${Math.max(6, ratio * 100)}%`, background: color }}
          />
        ))}
      </div>
    );
  }

  const step = width / Math.max(1, normalized.length - 1);
  const points: [number, number][] = normalized.map((r, i) => [i * step, height - r * height]);
  const line = curvedLine(points, height);
  const area = `${line} L${width},${height} L0,${height} Z`;
  return (
    // The height goes into the style as well as the viewBox: the stylesheet's own height won
    // over the viewBox, so a chart asked for eighty pixels was drawn fifty-six tall and every
    // caller's height was quietly ignored.
    <svg
      className="chart"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={name}
      style={{ height }}
    >
      <defs>
        {/* The area is a gradient out of the tint rather than a flat wash: it fades to
            nothing at the floor, so the chart stays legible over any surface. */}
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity={0.32} />
          <stop offset="100%" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>
      {/* Four hairline rules, at the same fraction of the plot whatever its height, so a series
          can be read against a fixed scale rather than only against itself. */}
      {/* Only the charts tall enough to read them: a 30px tile with four rules in it is a grid,
          not a guide. */}
      {variant === "area" && height >= 48 && (
        <g className="chart-grid" stroke="var(--line)" strokeWidth="1" vectorEffect="non-scaling-stroke">
          <path d={[0, 1, 2, 3, 4].map((i) => `M0 ${((height * i) / 4).toFixed(1)}H${width}`).join("")} fill="none" />
        </g>
      )}
      {variant === "area" && <path d={area} fill={`url(#${gradId})`} />}
      <path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}, sameChart);

/**
 * A stretch of history on its real time axis (see buildSeries): each run of buckets is its own
 * subpath, so a stretch with no record is blank rather than joined up. The lighter band behind
 * the line is the highest value each bucket reached, which is what an average hides.
 */
export const HistoryPlot = memo(function HistoryPlot({
  built,
  ceiling,
  color,
  height,
  label,
  name,
}: {
  built: BuiltSeries;
  ceiling: number;
  color: string;
  height: number;
  /** The series' visible name, when the card that holds the plot names it. */
  label?: string;
  /**
   * The dictionary key the plot is read out under. It is separate from `label` because the
   * name a card shows is not the name the chart needs: a card that draws one series shows
   * no caption at all, so without this every history plot was announced as "History chart".
   */
  name?: Key;
}) {
  const { t } = useI18n();
  const width = 240;
  const paths = useMemo(() => seriesPaths(built, width, height, ceiling), [built, height, ceiling]);
  return (
    <svg
      className="chart history-plot"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={name ? t(name) : chartName(t, label, "chart.history")}
      style={{ height }}
    >
      {height >= 48 && (
        <g className="chart-grid" stroke="var(--line)" strokeWidth="1" vectorEffect="non-scaling-stroke">
          <path d={[0, 1, 2, 3, 4].map((i) => `M0 ${((height * i) / 4).toFixed(1)}H${width}`).join("")} fill="none" />
        </g>
      )}
      {paths.envelope && <path d={paths.envelope} fill={color} opacity={0.1} />}
      {paths.area && <path d={paths.area} fill={color} opacity={0.18} />}
      {paths.line && (
        <path
          d={paths.line}
          fill="none"
          stroke={color}
          strokeWidth={1.5}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      )}
    </svg>
  );
});

export function CoreGrid({ values, units }: { values: number[]; units: UnitPrefs }) {
  const { t } = useStore();
  return (
    <div className="core-grid">
      {values.map((value, i) => (
        <Hint key={i} label={`${i}: ${Math.round(value)}%`} delayDuration={0}>
          <div className="core">
            {/* Height rather than a scale: twenty bars cost nothing to lay out, and scaling
                one would squash its gradient along with it. */}
            <div className="core-track">
              <div className="core-fill" style={{ height: `${Math.min(100, Math.max(0, value))}%` }} />
            </div>
            <span className="core-index">{i}</span>
          </div>
        </Hint>
      ))}
      <p className="hint faint core-grid-caption">
        {t("cpu.perCoreAverage", {
          average: formatPercent(
            values.reduce((a, b) => a + b, 0) / Math.max(1, values.length),
            units.locale,
            0,
          ),
          cores: values.length,
        })}
      </p>
    </div>
  );
}

const PILL_VARIANT: Record<string, NonNullable<BadgeProps["variant"]>> = {
  "": "default",
  accent: "accent",
  faint: "faint",
  danger: "danger",
  warn: "warn",
  note: "note",
};

export function Pill({
  children,
  tone,
  className,
}: {
  children: ReactNode;
  tone?: string;
  className?: string;
}) {
  return (
    <Badge variant={PILL_VARIANT[tone ?? ""]} className={className}>
      {children}
    </Badge>
  );
}

/**
 * Eases a number towards its latest reading instead of snapping to it.
 *
 * The sampler reports once a second, and a headline that jumps by nine every second reads as
 * a glitch rather than as a machine that is working. Each new reading is walked to over a few
 * hundred milliseconds from wherever the previous animation had got to, so a change that
 * arrives mid-flight stays smooth instead of restarting.
 */
export function useTweenedNumber(value: number, ms = 420, ease = true): number {
  const [shown, setShown] = useState(value);
  const position = useRef(value);

  useEffect(() => {
    if (value === position.current) return;
    // A window that is hidden has no frames to ease across: rAF does not run there, and the
    // animation would sit part way until the window came back. It lands on the value at once.
    if (
      !ease ||
      document.visibilityState === "hidden" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      position.current = value;
      setShown(value);
      return;
    }
    const from = position.current;
    const started = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - started) / ms);
      const eased = 1 - Math.pow(1 - t, 3);
      position.current = from + (value - from) * eased;
      setShown(position.current);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value, ms]);

  return shown;
}

/**
 * A headline figure that moves. `null` is the honest "no reading" case and stays a dash:
 * easing towards zero would claim the machine went quiet.
 *
 * `ease={false}` is for rates. A throughput has no continuous value to walk towards — the
 * number between two one-second samples is a figure that was never measured — so easing it
 * manufactures motion out of noise. State quantities (percentage, bytes in use, degrees) keep
 * the easing because those really do change smoothly.
 */
export function Tween({
  value,
  format,
  className,
  style,
  ease = true,
}: {
  value: number | null;
  format: (n: number) => string;
  className?: string;
  style?: CSSProperties;
  ease?: boolean;
}) {
  const shown = useTweenedNumber(value ?? 0, 420, ease);
  return (
    <span className={className} style={style}>
      {value === null ? "—" : format(shown)}
    </span>
  );
}

/**
 * A share of something, drawn as a bar. It is a progress bar to a screen reader — a filled
 * track says nothing on its own — and it says how much of the whole it is filled to.
 */
export const Meter = memo(function Meter({ ratio, color, label }: { ratio: number; color: string; label?: string }) {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
  return (
    <div
      className="meter"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped * 100)}
    >
      <div className="meter-fill" style={{ transform: `scaleX(${clamped})`, background: color }} />
    </div>
  );
});

export function AvailabilityNote({ state, t }: { state: Availability; t: Translate }) {
  if (state === "ok") return null;
  const key = state === "partial" ? "state.partial" : "state.unavailable";
  return (
    <div className="unavailable">
      <span className="dot" />
      <span className="unavailable-text">{t(key)}</span>
    </div>
  );
}

const KIND_TONE: Record<AppInfo["kind"], string> = {
  app: "",
  background: "faint",
  service: "faint",
  system: "faint",
  packaged: "",
};

export type { AppMetric } from "../lib/apps";
export { appValue } from "../lib/apps";

function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);
  useEffect(() => {
    const query = window.matchMedia(`(resolution: ${dpr}dppx)`);
    const update = () => setDpr(window.devicePixelRatio || 1);
    query.addEventListener("change", update);
    window.addEventListener("resize", update);
    return () => {
      query.removeEventListener("change", update);
      window.removeEventListener("resize", update);
    };
  }, [dpr]);
  return dpr;
}

const iconRequests = new Map<string, Promise<AppIconReply>>();

function iconCacheKey(exePath: string, pid: number | undefined, hwnd: number | undefined, tier: IconTier): string {
  return `${exePath}|${pid ?? ""}|${hwnd ?? ""}|${tier}`;
}

function loadIcon(
  key: string,
  exePath: string,
  tier: IconTier,
  pid?: number,
  hwnd?: number,
): Promise<AppIconReply> {
  const running = iconRequests.get(key);
  if (running) return running;
  const request = ipc
    .appIcon(exePath, tier, pid, hwnd)
    .catch(() => ({ status: "unsupported" }) as AppIconReply)
    .then((reply) => {
      cacheAppIcon(key, exePath, tier, reply);
      iconRequests.delete(key);
      return reply;
    });
  iconRequests.set(key, request);
  return request;
}

/**
 * A program's own icon, with the initial behind it when extraction failed.
 */
export const AppIcon = memo(function AppIcon({
  fallback,
  name,
  seed,
  exePath,
  pid,
  hwnd,
}: {
  name: string;
  seed: string;
  exePath?: string;
  pid?: number;
  hwnd?: number;
  fallback?: ReactNode;
}) {
  const { t } = useStore();
  const tier = iconTierFor(useDevicePixelRatio());
  const key = exePath ? iconCacheKey(exePath, pid, hwnd, tier) : "";
  const [reply, setReply] = useState<AppIconReply | null>(() =>
    key ? iconReplies.get(key) ?? null : null,
  );

  useEffect(() => {
    if (!key || !exePath) {
      setReply(null);
      return;
    }
    const known = iconReplies.get(key);
    if (known) {
      setReply(known);
      return;
    }
    setReply(null);
    let current = true;
    void loadIcon(key, exePath, tier, pid, hwnd).then((next) => {
      if (current) setReply(next);
    });
    return () => {
      current = false;
    };
  }, [key, exePath, tier, pid, hwnd]);

  const view = iconView(exePath ? reply : { status: "unsupported" });
  if (fallback && view.kind !== "image") return fallback;
  return (
    <IconFace
      view={view}
      name={name}
      seed={seed}
      t={t}
      onImageError={
        key && exePath
          ? () => {
              const failed: AppIconReply = { status: "unsupported" };
              cacheAppIcon(key, exePath, tier, failed);
              setReply(failed);
            }
          : undefined
      }
    />
  );
});

interface RowProps {
  app: AppInfo;
  /** What the row draws of `app` apart from the figures (see rowSignature). */
  signature: string;
  index: number;
  offset: number;
  label: string;
  value: string;
  ratio: number;
  pinned: boolean;
  t: Translate;
  measure: (node: Element | null) => void;
  onMenu: (app: AppInfo, label: string, element: HTMLElement, event?: React.MouseEvent<HTMLElement>) => void;
  onOpen: (key: string) => void;
  onQuit: (app: AppInfo) => void;
}

/** Rows are compared by what they draw, since every sample brings new `app` objects (see AppRow). */
function sameRow(a: RowProps, b: RowProps): boolean {
  return (
    a.signature === b.signature &&
    a.index === b.index &&
    a.offset === b.offset &&
    a.label === b.label &&
    a.value === b.value &&
    a.ratio === b.ratio &&
    a.pinned === b.pinned &&
    a.t === b.t &&
    a.measure === b.measure &&
    a.onMenu === b.onMenu &&
    a.onQuit === b.onQuit
  );
}

/**
 * One application. The row itself takes focus, so the keyboard reaches the same menu the
 * pointer does (ContextMenu key or Shift+F10); the × stays a pointer shortcut out of the tab
 * order, since the menu's Quit… covers it.
 *
 * The row is a button to a screen reader — it opens the app's details when it is pressed —
 * so it says so, and says which row of the list it is.
 *
 * Every sample hands each row a new `app` object, so the row is compared by what it draws: its
 * signature, its formatted figure and meter, and its place. A row whose figures did not move is
 * not rendered again; its handlers are the table's stable ones, so nothing else changes. The
 * `app` it holds can be one sample old, which only matters for fields the signature carries.
 */
const AppRow = memo(function AppRow({
  app,
  index,
  offset,
  label,
  value,
  ratio,
  pinned,
  t,
  measure,
  onMenu,
  onOpen,
  onQuit,
}: RowProps) {
  // The synthetic row is a count of processes that need administrative rights to open, not an
  // application: it has no figures, and it must never offer to close anything.
  const unreadable = app.key === UNREADABLE_GROUP;
  const hint = unreadable ? t("list.unreadableHint") : visibleWindowTitles(app).join("\u000a") || app.exePath || label;
  const services = serviceNote(app, t);
  return (
    <Hint className="max-w-[420px] whitespace-pre-line text-left" label={hint}>
      <div
        data-index={index}
        ref={measure}
        tabIndex={0}
        role="button"
        // Where the row sits in the list, so that "row 4 of 60" can be said: the list is
        // virtualised, so a screen reader is told its place in the whole, not in the window.
        aria-posinset={index + 1}
        className={`row clickable ${pinned ? "pinned" : ""}`}
        style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${offset}px)` }}
        onClick={() => !unreadable && onOpen(app.key)}
        onKeyDown={(event) => {
          // Enter or Space opens the app's details; the menu key (ContextMenu, Shift+F10)
          // brings up the same menu a right click does, as the row's focus implies.
          if (isMenuKey(event)) {
            event.preventDefault();
            onMenu(app, label, event.currentTarget);
          } else if ((event.key === "Enter" || event.key === " ") && !unreadable) {
            event.preventDefault();
            onOpen(app.key);
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          onMenu(app, label, event.currentTarget, event);
        }}
      >
        <AppIcon
          name={label}
          seed={app.key}
          exePath={app.exePath || undefined}
          pid={app.mainPid}
          hwnd={app.windows.find((window) => window.visible)?.hwnd}
        />
        <div className="row-main">
          <span className="row-name">{label}</span>
          <span className={`row-sub ${KIND_TONE[app.kind]}`}>
            {t(`kind.${app.kind}`)}
            {app.processCount > 1 ? ` · ${app.processCount} ${t("label.processes").toLowerCase()}` : ""}
            {services ? ` · ${services}` : ""}
            {app.control?.paused
              ? ` · ${t("control.paused")}`
              : app.control?.efficiency
                ? ` · ${t("control.efficiencyShort")}`
                : ""}
            {app.listeningPorts.length > 0 ? ` · ${app.listeningPorts.slice(0, 4).join(", ")}` : ""}
          </span>
        </div>
        <div className="row-meter">
          <Meter ratio={unreadable ? 0 : ratio} color="var(--accent)" />
        </div>
        <span className="row-value num">{unreadable ? "—" : value}</span>
        {canQuit(app) && (
          <button
            type="button"
            className="row-quit"
            tabIndex={-1}
            onClick={(event) => {
              event.stopPropagation();
              onQuit(app);
            }}
            aria-label={t("action.quitApp")}
          >
            ×
          </button>
        )}
      </div>
    </Hint>
  );
}, sameRow);

type RankingMode =
  | { mode: "overview"; metric: AppMetric; onMetricChange: (metric: AppMetric) => void; cap: number }
  | { mode: "cpu" | "memory" | "disk" | "network"; metric?: never; onMetricChange?: never; cap?: never };

export function AppTable({
  mode,
  apps,
  metric: selected,
  onMetricChange,
  units,
  t,
  cap,
  seedQuery,
}: RankingMode & {
  apps: AppInfo[];
  units: UnitPrefs;
  t: Translate;
  seedQuery?: string;
}) {
  const metric = mode === "overview" ? selected : mode === "network" ? "connections" : mode;
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const { requestQuit, openDetail } = useStore();
  const [pins, togglePin] = usePins();
  const [query, setQuery] = useState(seedQuery ?? "");
  const [held, setHeld] = useState<string[] | null>(null);
  const [menu, setMenu] = useState<AppMenuTarget | null>(null);
  const pointerInside = useRef(false);
  useEffect(() => {
    if (seedQuery !== undefined) setQuery(seedQuery);
  }, [seedQuery]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return apps;
    return apps.filter(
      (a) =>
        appLabel(a, t).toLowerCase().includes(needle) ||
        a.name.toLowerCase().includes(needle) ||
        a.exePath.toLowerCase().includes(needle) ||
        a.pids.some((p) => String(p) === needle),
    );
  }, [apps, query, t]);

  const ordered = useMemo(() => orderApps(filtered, mode === "overview" ? pins : [], metric), [filtered, pins, metric, mode]);
  const latest = useRef(ordered);
  latest.current = ordered;

  const remaining = mode === "memory" && !query.trim() ? ordered.length - 8 : 0;
  const limit = remaining > 0 && !expanded ? 8 : cap;

  // The cap comes after the hold, so a held list keeps the same rows, not just the same order.
  const rows = useMemo(() => {
    const shown = holdOrder(ordered, held);
    return limit ? shown.slice(0, limit) : shown;
  }, [ordered, held, limit]);

  const hold = useCallback(() => setHeld((current) => current ?? latest.current.map((a) => a.key)), []);

  // A pin, a new sort or a new search is the user's own doing: show its result at once, and
  // keep holding that order if the list was being held.
  const pinsKey = pins.join("\u000a");
  useEffect(() => {
    setHeld((current) => (current ? latest.current.map((a) => a.key) : null));
  }, [pinsKey, metric, query]);

  useEffect(() => {
    if (!held) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setHeld(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [held]);

  const openMenu = useCallback(
    (app: AppInfo, label: string, element: HTMLElement, event?: React.MouseEvent<HTMLElement>) => {
      hold();
      setMenu(menuTarget(app, label, element, event));
    },
    [hold],
  );
  const closeMenu = useCallback(() => {
    setMenu(null);
    if (!pointerInside.current) setHeld(null);
  }, []);

  const peak = Math.max(1, ...rows.map((a) => appValue(a, metric)));

  // The list scrolls with the page rather than in its own box, so the virtualiser needs
  // the distance between the scroller's top and the list's top. That distance is only
  // stable while everything above the list keeps its height, and the cards above do move
  // (an insight row appears, a graph reflows when the window resizes). Observing the list,
  // the `.content` scroller, and its content stack catches layout shifts without forcing a
  // synchronous `getBoundingClientRect()` on every 1-second metrics tick.
  const listRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLElement | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);

  const measure = useCallback(() => {
    const list = listRef.current;
    const scroller = scrollRef.current;
    if (!list || !scroller) return;
    const next =
      list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    // Setting the same number back into state would re-render, which would measure again.
    setScrollMargin((prev) => (Math.abs(prev - next) < 0.5 ? prev : Math.round(next)));
  }, []);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const scroller = (list.closest(".content") as HTMLElement | null) ?? null;
    scrollRef.current = scroller;
    setScrollEl(scroller);
    measure();
  }, [measure]);

  useEffect(() => {
    const scroller = scrollEl;
    if (!scroller) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    const observer = new ResizeObserver(measure);
    if (listRef.current) observer.observe(listRef.current);
    observer.observe(scroller);
    const stack = scroller.firstElementChild;
    if (stack && stack !== listRef.current) observer.observe(stack);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [scrollEl, measure]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollEl,
    // Measured in the browser: an application row is 47px tall (7px of padding twice over
    // two lines of text). The estimate is what sizes the scrollbar before the first row is
    // measured, so an off-by-ten guess shows as a blank strip while scrolling fast.
    estimateSize: () => 47,
    overscan: 8,
    scrollMargin,
  });

  const format = (app: AppInfo) => {
    switch (metric) {
      case "cpu":
        return formatPercent(cpuDisplay(app.cpuPercent, units), units.locale, app.cpuPercent >= 10 ? 0 : 1);
      case "memory":
        return formatBytes(app.memoryBytes, units);
      case "disk":
        return formatRate(app.readBytesPerSecond + app.writeBytesPerSecond, units, "storage");
      case "network":
      case "connections":
        return String(app.connections);
    }
  };

  return (
    <div className="app-table" data-mode={mode}>
      <div className="table-tools">
        <input
          className="find"
          aria-label={t("action.searchPlaceholder")}
          placeholder={t("action.searchPlaceholder")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          spellCheck={false}
        />
        {mode === "overview" && (
          <ToggleGroup
            type="single"
            className="ml-auto"
            value={metric}
            onValueChange={(next) => {
              if (next) onMetricChange(next as AppMetric);
            }}
            aria-label={t("list.sortBy")}
          >
            {(["cpu", "memory", "disk", "connections"] as AppMetric[]).map((key) => (
              <ToggleChip key={key} value={key}>
                {t(`list.${key === "connections" ? "network" : key}`)}
              </ToggleChip>
            ))}
          </ToggleGroup>
        )}
        {remaining > 0 && (
          <Button
            variant="chip"
            className="ml-auto"
            aria-controls={listId}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? t("memory.less") : t("memory.more", { count: remaining })}
          </Button>
        )}
      </div>
      <div
        className="rows"
        id={listId}
        ref={listRef}
        data-count={rows.length}
        data-held={held ? "" : undefined}
        style={rows.length > 0 ? { position: "relative", height: virtualizer.getTotalSize() } : undefined}
        onPointerEnter={() => {
          pointerInside.current = true;
          hold();
        }}
        onPointerLeave={() => {
          pointerInside.current = false;
          if (!menu) setHeld(null);
        }}
      >
        {virtualizer.getVirtualItems().map((item) => {
          const app = rows[item.index];
          if (!app) return null;
          return (
            <AppRow
              key={app.key}
              app={app}
              signature={rowSignature(app)}
              index={item.index}
              offset={item.start - scrollMargin}
              label={appLabel(app, t)}
              value={format(app)}
              ratio={appValue(app, metric) / peak}
              pinned={pins.includes(app.key)}
              t={t}
              measure={virtualizer.measureElement}
              onMenu={openMenu}
              onOpen={openDetail}
              onQuit={requestQuit}
            />
          );
        })}
        {rows.length === 0 && <p className="empty faint">{t("state.noData")}</p>}
      </div>
      {menu && (
        <AppMenu target={menu} pinned={pins.includes(menu.app.key)} onTogglePin={togglePin} onClose={closeMenu} />
      )}
    </div>
  );
}

/**
 * Nothing closes without being asked first, and force quit is offered separately rather
 * than taken for granted — the same two-step the Mac version uses.
 *
 * Radix owns the behaviour: focus moves in and back out, Escape and the backdrop dismiss,
 * the rest of the page is inert while it is up, and the node stays mounted for the exit
 * animation. That last part is why the previous value is kept in a ref — the store has
 * already forgotten which app was asked about by the time the animation is halfway done,
 * and a dialog that empties itself while sliding away is worse than no animation.
 */
export function QuitDialog() {
  const { pendingQuit, clearQuit, requestQuit, pushToast, t } = useStore();
  const lastAskedAbout = useRef<QuitRequest | null>(null);
  if (pendingQuit) lastAskedAbout.current = pendingQuit;
  const request = pendingQuit ?? lastAskedAbout.current;
  if (!request) return null;
  const { app, preferForce } = request;
  const name = appLabel(app, t);
  const title = t(preferForce ? "action.confirmForceQuit" : "action.confirmQuit", { name });

  // The answer used to be discarded, so an app with no visible window ignored Quit in silence.
  // It now comes back as a notice, and "no window" offers the one thing that can still work.
  const run = (force: boolean) => {
    clearQuit();
    void ipc.quitApp(app.key, force).then((result) => {
      const outcome = quitMessageKey(result);
      pushToast({
        tone: outcome.tone,
        text: t(outcome.key, { name, count: outcome.count }),
        action: outcome.offerForce
          ? { label: t("action.forceQuit"), run: () => requestQuit(app, true) }
          : undefined,
      });
    });
  };

  return (
    <Dialog open={Boolean(pendingQuit)} onOpenChange={(next) => !next && clearQuit()}>
      <DialogContent label={title}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {preferForce
              ? t("action.confirmForceQuitBody", { count: app.processCount })
              : t("action.confirmQuitBody", { count: app.processCount })}
          </DialogDescription>
          {/* The window titles are a detail, not the dialog's description: a dialog can only
              have one, and the description is the one a screen reader reads out. */}
          {visibleWindowTitles(app).length > 0 && (
            <p className="mt-1.5 truncate text-[11.5px] text-ink-2">
              {visibleWindowTitles(app).slice(0, 3).join(" · ")}
            </p>
          )}
        </DialogHeader>
        <DialogActions>
          {/* The safe action takes focus first, so Enter on an open dialog cancels it. */}
          <DialogClose>
            <Button variant="chip" autoFocus>
              {t("action.cancel")}
            </Button>
          </DialogClose>
          <span className="spacer" />
          {/* After "no window to close", force quit is the answer being offered, so it is the
              filled button and Quit steps back - but focus still starts on Cancel. */}
          <Button
            variant="danger"
            className={
              preferForce ? "border-transparent bg-destructive text-destructive-foreground hover:bg-destructive" : undefined
            }
            onClick={() => run(true)}
          >
            {t("action.forceQuit")}
          </Button>
          <Button variant={preferForce ? "chip" : "primary"} onClick={() => run(false)}>
            {t("action.quitApp")}
          </Button>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Outcomes that need saying but not answering: they sit in a corner, go away on their own,
 * and are read out politely by a screen reader rather than interrupting it.
 */
export function Toaster() {
  const { toasts, dismissToast, t } = useStore();
  return (
    <div className="toaster" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast ${toast.tone}`}>
          <span className="toast-text">{toast.text}</span>
          {toast.action && (
            <Button
              variant="chip"
              className="border-input"
              onClick={() => {
                dismissToast(toast.id);
                toast.action?.run();
              }}
            >
              {toast.action.label}
            </Button>
          )}
          <button type="button" className="toast-close" aria-label={t("action.dismiss")} onClick={() => dismissToast(toast.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
