import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

type SwitchProps = Omit<ComponentProps<"input">, "type" | "role" | "defaultChecked" | "checked" | "onChange" | "aria-checked"> & {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
};

// A native checkbox keeps label activation and Space working inside a settings row.
export function Switch({ checked, onCheckedChange, className, ...props }: SwitchProps) {
  return (
    <input
      {...props}
      type="checkbox"
      role="switch"
      className={cn("ui-switch", className)}
      checked={checked}
      aria-checked={checked}
      onChange={(event) => onCheckedChange(event.currentTarget.checked)}
    />
  );
}
