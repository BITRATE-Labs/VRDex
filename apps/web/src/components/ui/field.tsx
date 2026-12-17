import type { ComponentPropsWithoutRef, ReactNode, Ref } from "react";

import { cn } from "@/lib/cn";

// `w-full min-w-0` is load-bearing, not decoration. A grid item defaults to
// `min-width: auto`, so a control wide enough at its intrinsic minimum — a
// select is as wide as its longest option, and these have sentence-length ones —
// sizes its track past the container instead of shrinking. On a phone that ran
// every field off the right edge of its card and under the edge of the screen.
const fieldControlClassName =
  "control-focus w-full min-h-(--bl-control-lg) min-w-0 rounded-control border-(length:--bl-control-border-width) border-field-border bg-surface-strong px-[min(var(--bl-field-padding-x),4vw)] py-2.5 font-normal transition-colors duration-(--bl-duration-fast) ease-(--bl-ease-standard) motion-reduce:transition-none placeholder:text-muted focus:border-accent disabled:cursor-not-allowed disabled:opacity-(--bl-control-disabled-opacity)";

export function Field({ children, className }: { children: ReactNode; className?: string }) {
  // Same reason: the label is itself the grid item in most of these layouts, so
  // it has to be allowed to shrink before the control inside it can.
  return (
    <label className={cn("grid min-w-0 gap-(--bl-control-gap) text-sm font-medium", className)}>{children}</label>
  );
}

export function FieldText({ className, ...props }: ComponentPropsWithoutRef<"span">) {
  return <span className={cn("text-xs leading-5 text-muted", className)} {...props} />;
}

export function Input({ className, ...props }: ComponentPropsWithoutRef<"input">) {
  return <input className={cn(fieldControlClassName, className)} {...props} />;
}

// `ref` added explicitly rather than by switching to `ComponentProps`, which
// resolves `onChange` differently and loses event inference at every other call
// site. React 19 passes `ref` as an ordinary prop; the profile switcher needs
// one so focus can be moved to it when the profile it names disappears.
export function Select({
  className,
  ...props
}: ComponentPropsWithoutRef<"select"> & { ref?: Ref<HTMLSelectElement> }) {
  return <select className={cn(fieldControlClassName, "control-select pr-10", className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentPropsWithoutRef<"textarea">) {
  return <textarea className={cn(fieldControlClassName, className)} {...props} />;
}

/**
 * A checkbox and its label as one control.
 *
 * Not `Field`: that stacks its children in a grid, which puts a checkbox above
 * its own text. These read across.
 */
export function CheckboxField({
  children,
  className,
  ...props
}: ComponentPropsWithoutRef<"input"> & { children: ReactNode }) {
  return (
    <label
      className={cn(
        "flex min-h-(--bl-control-lg) min-w-0 cursor-pointer items-center gap-(--bl-control-gap) rounded-control border-(length:--bl-control-border-width) border-field-border bg-surface-strong px-[min(var(--bl-field-padding-x),4vw)] py-2 text-sm font-normal transition-colors duration-(--bl-duration-fast) ease-(--bl-ease-standard) motion-reduce:transition-none hover:border-accent has-checked:border-accent has-disabled:cursor-not-allowed has-disabled:opacity-(--bl-control-disabled-opacity)",
        className,
      )}
    >
      <input
        className="control-focus size-(--bl-icon-sm) shrink-0 accent-accent"
        type="checkbox"
        {...props}
      />
      {children}
    </label>
  );
}
