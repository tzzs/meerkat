import { memo, useMemo } from "react";
import { CircleHelp, Lock } from "lucide-react";

import type { Translate } from "../i18n";
import {
  AVATAR_PX,
  type IconBadge,
  type IconFailure,
  type IconView,
} from "../lib/icons";

interface MonogramProps {
  name: string;
  seed: string;
  status?: IconFailure | "pending";
  title?: string;
  badge?: IconBadge;
}

/**
 * A coloured initial, carrying why the real icon is missing.
 */
export const Monogram = memo(function Monogram({
  name,
  seed,
  status,
  title,
  badge,
}: MonogramProps) {
  const hue = useMemo(() => {
    let h = 0;
    for (const c of seed) h = (h * 31 + c.charCodeAt(0)) % 360;
    return h;
  }, [seed]);
  return (
    <span
      className="mono-avatar"
      data-icon-status={status}
      style={{ background: `hsl(${hue} 42% 34%)`, color: `hsl(${hue} 70% 86%)` }}
      title={title}
      aria-label={title}
    >
      {(name.trim()[0] ?? "?").toUpperCase()}
      {badge === "lock" && <Lock className="icon-badge" aria-hidden />}
      {badge === "question" && <CircleHelp className="icon-badge" aria-hidden />}
    </span>
  );
});

export const IconFace = memo(function IconFace({
  view,
  name,
  seed,
  t,
  onImageError,
}: {
  view: IconView;
  name: string;
  seed: string;
  t: Translate;
  onImageError?: () => void;
}) {
  if (view.kind === "image") {
    return (
      <img
        className="app-icon"
        src={view.src}
        width={AVATAR_PX}
        height={AVATAR_PX}
        alt=""
        draggable={false}
        onError={onImageError}
      />
    );
  }
  return (
    <Monogram
      name={name}
      seed={seed}
      status={view.status}
      title={view.titleKey ? t(view.titleKey) : undefined}
      badge={view.badge}
    />
  );
});
