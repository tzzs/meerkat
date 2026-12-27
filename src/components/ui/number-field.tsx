import { useId, type ComponentProps, type ReactNode } from "react";

type NumberFieldProps = Omit<ComponentProps<"input">, "type" | "suffix"> & {
  suffix?: ReactNode;
  error?: string;
};

// Preserve incomplete decimal input until the caller commits and validates the draft.
export function NumberField({ suffix, error, inputMode = "decimal", ...props }: NumberFieldProps) {
  const errorId = useId();
  const description = [props["aria-describedby"], error && errorId].filter(Boolean).join(" ");
  return (
    <span className="number-box">
      <input
        {...props}
        type="text"
        inputMode={inputMode}
        aria-invalid={error ? true : props["aria-invalid"]}
        aria-describedby={description || undefined}
      />
      {suffix != null && <span className="muted">{suffix}</span>}
      {error && <span id={errorId} className="field-error" role="alert">{error}</span>}
    </span>
  );
}
