import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { appLabel } from "../lib/apps";
import { formatPercent } from "../lib/format";
import { treemap, type TreemapBox, type TreemapData } from "../lib/treemap";
import { useStore } from "../lib/store";
import type { AppInfo, AppKind } from "../lib/types";
import type { Key } from "../i18n/en";
import { Button } from "./ui/button";

const DEFAULT_WIDTH = 960;
const DEFAULT_HEIGHT = 300;

/** Deeper with the app's share, so the biggest boxes read first; capped for text contrast. */
const tint = (box: TreemapBox) =>
  box.kind === "other" ? 12 : Math.min(38, 18 + Math.sqrt(box.share) * 34);

/** WizTree-style soft semantic hue by app kind so adjacent blocks read apart clearly. */
function kindTone(kind: AppKind, fallbackTone: string): string {
  switch (kind) {
    case "app":
      return fallbackTone;
    case "packaged":
      return "var(--m-network)";
    case "background":
      return "var(--m-disk)";
    case "service":
    case "system":
      return "var(--m-gpu)";
  }
}

const KIND_ORDER: readonly AppKind[] = ["app", "packaged", "background", "service", "system"];
const KIND_LABEL: Record<AppKind, Key> = {
  app: "kind.app",
  packaged: "kind.packaged",
  background: "kind.background",
  service: "kind.service",
  system: "kind.system",
};

/**
 * The apps a drilled level was opened on. Keys rather than app objects, so the level follows the
 * live sample when one of them grows or closes.
 */
interface Level {
  keys: readonly string[];
}

export interface AppTreemapProps {
  apps: readonly AppInfo[];
  valueOf: (app: AppInfo) => number;
  label: string;
  tone: string;
  format: (value: number) => string;
  caption: (mapped: number) => string;
  levelCaption: (count: number, mapped: number) => string;
}

export function AppTreemap({ apps, valueOf, label, tone, format, caption, levelCaption }: AppTreemapProps) {
  const { units, t, openDetail } = useStore();
  const mapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: DEFAULT_WIDTH, h: DEFAULT_HEIGHT });
  const [trail, setTrail] = useState<Level[]>([]);
  // The pointer holds the layout still: a box that moves while it is being aimed at is a box
  // that gets the wrong app's detail sheet.
  const [held, setHeld] = useState<TreemapData | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const safeApps = useMemo(() => (Array.isArray(apps) ? apps : []), [apps]);

  useLayoutEffect(() => {
    const node = mapRef.current;
    if (!node) return;
    const measure = () => {
      const w = node.clientWidth;
      const h = node.clientHeight;
      if (w > 0 && h > 0) {
        setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Filtered against the live apps rather than the apps the level was opened on, so a level
  // keeps meaning the same programs while their sizes change under it.
  const scoped = useMemo(() => {
    const keys = trail[trail.length - 1]?.keys;
    if (!keys) return safeApps;
    const scope = new Set(keys);
    return safeApps.filter((app) => scope.has(app.key));
  }, [safeApps, trail]);
  const aspectRatio = size.w > 0 && size.h > 0 ? size.w / size.h : DEFAULT_WIDTH / DEFAULT_HEIGHT;
  const live = useMemo(() => treemap(scoped, valueOf, aspectRatio), [scoped, valueOf, aspectRatio]);
  const map = held ?? live;
  const level = trail[trail.length - 1] ?? null;
  const appCount = map.boxes.reduce((count, box) => count + (box.kind === "app" ? 1 : box.apps.length), 0);

  const presentKinds = useMemo(() => {
    const seen = new Set<AppKind>();
    for (const box of map.boxes) {
      if (box.kind === "app") seen.add(box.app.kind);
    }
    return KIND_ORDER.filter((k) => seen.has(k));
  }, [map.boxes]);

  const hoveredBox = useMemo(() => {
    if (!hoveredKey) return null;
    return map.boxes.find((box) => (box.kind === "app" ? box.app.key : "__other__") === hoveredKey) ?? null;
  }, [map.boxes, hoveredKey]);

  const enter = (box: Extract<TreemapBox, { kind: "other" }>) => {
    const nextKeys = box.apps.map((app) => app.key);
    setTrail((current) => {
      const top = current[current.length - 1];
      if (top && top.keys.length === nextKeys.length && top.keys[0] === nextKeys[0]) return current;
      return [...current, { keys: nextKeys }];
    });
    setHeld(null);
    setHoveredKey(null);
  };
  const back = () => {
    setTrail((current) => current.slice(0, -1));
    setHeld(null);
    setHoveredKey(null);
  };

  if (map.boxes.length === 0 && !level) return <p className="empty">{t("treemap.empty")}</p>;

  const renderInspector = () => {
    if (hoveredBox) {
      if (hoveredBox.kind === "app") {
        const name = appLabel(hoveredBox.app, t);
        const swatch = kindTone(hoveredBox.app.kind, tone);
        return (
          <div className="app-map-inspect-active">
            <span className="app-map-swatch" style={{ background: swatch }} aria-hidden="true" />
            <strong className="app-map-inspect-name">{name}</strong>
            <span className="app-map-inspect-meta">{t(KIND_LABEL[hoveredBox.app.kind])}</span>
            <span className="app-map-inspect-value num">
              {format(hoveredBox.value)} · {formatPercent(hoveredBox.share * 100, units.locale, hoveredBox.share < 0.01 ? 1 : 0)}
            </span>
            {hoveredBox.app.processCount > 1 && (
              <span className="app-map-inspect-meta">
                {t("treemap.processes", { count: hoveredBox.app.processCount })}
              </span>
            )}
          </div>
        );
      }
      const previewNames = hoveredBox.apps
        .slice(0, 3)
        .map((a) => appLabel(a, t))
        .join("、");
      return (
        <div className="app-map-inspect-active">
          <span className="app-map-swatch app-map-swatch-other" aria-hidden="true" />
          <strong className="app-map-inspect-name">{t("treemap.other")}</strong>
          <span className="app-map-inspect-value num">
            {t("treemap.otherHint", { count: hoveredBox.apps.length, value: format(hoveredBox.value) })}
          </span>
          {previewNames && (
            <span className="app-map-inspect-meta truncate">
              {t("treemap.includes", { names: previewNames })}
            </span>
          )}
        </div>
      );
    }
    return (
      <div className="app-map-legend">
        {presentKinds.map((kind) => (
          <span key={kind} className="app-map-legend-item">
            <span className="app-map-swatch" style={{ background: kindTone(kind, tone) }} aria-hidden="true" />
            <span>{t(KIND_LABEL[kind])}</span>
          </span>
        ))}
        <span className="app-map-legend-hint">{t("treemap.hoverHint")}</span>
      </div>
    );
  };

  return (
    <div
      className="app-map-card"
      onPointerEnter={() => setHeld(live)}
      onPointerLeave={() => {
        setHeld(null);
        setHoveredKey(null);
      }}
      onPointerCancel={() => {
        setHeld(null);
        setHoveredKey(null);
      }}
    >
      {level && (
        <div className="app-map-trail">
          <Button variant="chip" className="border-border" onClick={back}>{t("treemap.back")}</Button>
          <span className="text-[12px] font-medium text-ink-2">{t("treemap.other")}</span>
        </div>
      )}
      <div
        ref={mapRef}
        className="app-map"
        role="group"
        aria-label={label}
        style={{ ["--map-tone" as string]: tone } as CSSProperties}
      >
        {map.boxes.length === 0 && <p className="empty">{t("treemap.empty")}</p>}
        {map.boxes.map((box) => {
          const rect = box.rect;
          const boxTone = box.kind === "app" ? kindTone(box.app.kind, tone) : tone;
          const pct = (v: number) => `${Number((v * 100).toFixed(4))}%`;
          const style = {
            left: pct(rect.x),
            top: pct(rect.y),
            width: pct(rect.w),
            height: pct(rect.h),
            ["--box-tone" as string]: boxTone,
            ["--tint" as string]: `${tint(box)}%`,
          } as CSSProperties;
          const boxW = rect.w * size.w;
          const boxH = rect.h * size.h;
          const name = box.kind === "app" ? appLabel(box.app, t) : t("treemap.other");
          const sizeText =
            box.kind === "app"
              ? format(box.value)
              : t("treemap.otherHint", { count: box.apps.length, value: format(box.value) });
          const previewTail =
            box.kind === "other" && box.apps.length > 0
              ? " · " + t("treemap.includes", { names: box.apps.slice(0, 3).map((a) => appLabel(a, t)).join(", ") })
              : "";
          const title =
            box.kind === "app"
              ? `${name} · ${sizeText} · ${formatPercent(box.share * 100, units.locale)}`
              : `${name} · ${sizeText}${previewTail} · ${t("treemap.enter")}`;
          // Pixel-aware visibility: show name whenever the block can comfortably fit a label,
          // and add size/action lines as vertical room allows.
          const showName = boxW >= 58 && boxH >= 24;
          const showSize = showName && boxW >= 64 && boxH >= 40;
          const showEnter = box.kind === "other" && showSize && boxH >= 56;
          const boxKey = box.kind === "app" ? box.app.key : "__other__";
          const content = showName && (
            <>
              <span className="map-box-name">{name}</span>
              {showSize && <span className="map-box-size num">{sizeText}</span>}
              {showEnter && <span className="map-box-enter">{t("treemap.enter")}</span>}
            </>
          );
          return box.kind === "app" ? (
            <button
              key={box.app.key}
              type="button"
              className="map-box treemap-box"
              style={style}
              title={title}
              aria-label={title}
              onPointerEnter={() => setHoveredKey(boxKey)}
              onFocus={() => setHoveredKey(boxKey)}
              onBlur={() => setHoveredKey((cur) => (cur === boxKey ? null : cur))}
              onClick={() =>
                openDetail(box.app.key, {
                  key: box.app.key,
                  name: box.app.name,
                  exePath: box.app.exePath,
                  kind: box.app.kind,
                })
              }
            >
              {content}
            </button>
          ) : (
            <div
              key="other"
              className="map-box treemap-box other"
              style={style}
              title={title}
              aria-label={title}
              role="button"
              tabIndex={0}
              onPointerEnter={() => setHoveredKey(boxKey)}
              onFocus={() => setHoveredKey(boxKey)}
              onBlur={() => setHoveredKey((cur) => (cur === boxKey ? null : cur))}
              onClick={() => enter(box)}
              onDoubleClick={() => enter(box)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                enter(box);
              }}
            >
              {content}
            </div>
          );
        })}
      </div>
      <div className="app-map-inspector" aria-live="polite">
        {renderInspector()}
      </div>
      <p className="hint faint">
        {level ? levelCaption(appCount, map.mappedValue) : caption(map.mappedValue)}
      </p>
    </div>
  );
}
