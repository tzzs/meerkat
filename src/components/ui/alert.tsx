import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

type AlertProps = ComponentProps<"div"> & { variant?: "danger" | "warning" };

export function Alert({ variant = "danger", className, ...props }: AlertProps) {
  // Non-blocking warnings can wait until the screen reader finishes its current message.
  return (
    <div
      role={variant === "danger" ? "alert" : "status"}
      {...props}
      data-variant={variant}
      className={cn("ui-alert", className)}
    />
  );
}
