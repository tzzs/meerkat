import { type HTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

/**
 * shadcn's Badge shape, which is what the app called a Pill. The variants are the three
 * states it was used in.
 */
const badgeVariants = cva(
  "inline-flex items-center gap-[5px] rounded-full px-[7px] py-0.5 text-[length:var(--text-badge)] font-semibold leading-4",
  {
    variants: {
      variant: {
        default: "bg-surface-3 text-[color:var(--ink-secondary)]",
        accent: "bg-accent-tint text-[color:var(--badge-accent)]",
        faint: "bg-surface-2 text-[color:var(--ink-secondary)]",
        danger: "bg-danger-tint text-[color:var(--badge-danger)]",
        warn: "bg-warn-tint text-[color:var(--badge-warn)]",
        note: "border border-dashed border-current bg-transparent text-[color:var(--ink-secondary)]",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
