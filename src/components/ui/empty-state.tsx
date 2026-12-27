import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The three things a panel can say when it has nothing to draw, which are not the same thing:
 * "not yet" is a moment, "nothing there" is a fact about the machine, and "it failed" is a
 * problem. They used to be one grey line, so a panel that had not asked anything yet looked
 * exactly like a panel whose answer was no, and a refused read looked like a machine with
 * nothing running.
 *
 * The role follows the meaning rather than the shape: a refusal is worth announcing at once
 * (`alert`), while the other two are the ordinary texture of a page and should wait for a
 * pause in the reader's attention (`status`).
 *
 * The copy is the caller's, not this component's: an empty table of saved sessions and an
 * empty table of Bluetooth devices are both empty, and they do not say the same thing.
 */
export type EmptyStateKind = "loading" | "empty" | "error";

export interface EmptyStateProps {
  /** Which of the three this is. */
  kind: EmptyStateKind;
  /** The one line that says what this state is. */
  title: string;
  /** The line that says why, when there is a why. */
  message?: string;
  /** What the reader can do about it: a retry, a start button. */
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ kind, title, message, action, className }: EmptyStateProps) {
  const urgent = kind === "error";
  return (
    <div
      role={urgent ? "alert" : "status"}
      aria-live={urgent ? "assertive" : "polite"}
      aria-busy={kind === "loading" ? true : undefined}
      className={cn("flex flex-col items-center gap-2 py-4 text-center text-[12px]", className)}
    >
      {kind === "loading" && (
        <span aria-hidden className="size-1.5 shrink-0 animate-pulse rounded-full bg-ink-3" />
      )}
      <p
        className={cn(
          "m-0 font-display text-[13px] font-semibold",
          urgent ? "text-destructive" : "text-foreground",
        )}
      >
        {title}
      </p>
      {message && <p className="m-0 max-w-[46ch] text-[11.5px] leading-[1.5] text-ink-3">{message}</p>}
      {action && <div className="mt-1 flex items-center justify-center gap-2">{action}</div>}
    </div>
  );
}
