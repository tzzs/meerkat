import type { Key } from "../i18n/en";

/** The painted slot for an app row, in CSS pixels. */
export const AVATAR_PX = 22;

export const ICON_TIERS = [16, 24, 32, 48] as const;
export type IconTier = (typeof ICON_TIERS)[number];

/** The smallest tier that covers the slot at the device scale. */
export function iconTierFor(dpr: number, cssPx = AVATAR_PX): IconTier {
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const needed = cssPx * scale;
  return ICON_TIERS.find((tier) => tier >= needed) ?? ICON_TIERS[ICON_TIERS.length - 1];
}

export type IconStatus = "ok" | "permissionDenied" | "pathMissing" | "noIconResource" | "unsupported";
export type IconFailure = Exclude<IconStatus, "ok">;

export type AppIconReply = { status: "ok"; dataUrl: string } | { status: IconFailure };

export type IconBadge = "lock" | "question";

export type IconView =
  | { kind: "image"; src: string }
  | {
      kind: "monogram";
      status: IconFailure | "pending";
      titleKey?: Key;
      badge?: IconBadge;
    };

export interface IconFallback {
  titleKey: Key;
  badge?: IconBadge;
}

/** One row per failure, so the component and its tests read the same policy. */
export const ICON_FALLBACK: Record<IconFailure, IconFallback> = {
  permissionDenied: { titleKey: "icon.permissionDenied", badge: "lock" },
  pathMissing: { titleKey: "icon.pathMissing" },
  noIconResource: { titleKey: "icon.noIconResource" },
  unsupported: { titleKey: "icon.unsupported", badge: "question" },
};

export function iconView(reply: AppIconReply | null): IconView {
  if (!reply) return { kind: "monogram", status: "pending" };
  if (reply.status === "ok") return { kind: "image", src: reply.dataUrl };
  return { kind: "monogram", status: reply.status, ...ICON_FALLBACK[reply.status] };
}
