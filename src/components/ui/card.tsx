import { type HTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * shadcn's Card shape, styled against Meerkat's tokens rather than shadcn's palette, so a
 * component copied from the registry can sit next to one we wrote without introducing a
 * second set of colours.
 *
 * The accent bar is a real element, not a `::before` matched on the inline style attribute:
 * the old rule was `.card[style*="--tone"]::before`, which stopped applying the moment
 * anything else wrote to the element's style.
 */

export function Card({
  className,
  tone,
  children,
  ...props
}: HTMLAttributes<HTMLElement> & { tone?: string }) {
  return (
    <section
      className={cn(
        "content-section relative min-w-0 overflow-hidden text-card-foreground",
        className,
      )}
      {...props}
    >
      {tone && (
        <span
          aria-hidden="true"
          className="absolute left-0 top-4 h-5 w-[3px] rounded-r-full"
          style={{ background: tone }}
        />
      )}
      {children}
    </section>
  );
}

export function CardHeader({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <header className={cn("mb-3 flex flex-wrap items-center gap-x-3 gap-y-2", className)} {...props} />;
}

export function CardTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h3
      className={cn(
        "m-0 text-sm font-[650] text-foreground",
        className,
      )}
      {...props}
    />
  );
}

/** What shadcn calls CardAction: the controls that sit at the far end of the header. */
export function CardTools({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("ml-auto flex max-w-full flex-wrap items-center gap-2", className)}>{children}</div>;
}
