import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentPropsWithoutRef } from "react";

import { cn } from "@/lib/cn";

export const buttonVariants = cva(
  // `cursor-pointer` is explicit because Tailwind v4's preflight sets
  // `button { cursor: default }`, which v3 did not. Every `Button` in the app
  // lost its pointer on the v4 upgrade without rendering any differently — the
  // affordance simply stopped reading as clickable.
  // Let labels grow at large text sizes while keeping room for words on phones.
  "control-focus inline-flex max-w-full cursor-pointer items-center justify-center gap-(--bl-control-gap) rounded-control text-sm font-(--bl-control-weight) wrap-break-word transition-[background-color,border-color,color] duration-(--bl-duration-fast) ease-(--bl-ease-standard) motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-(--bl-control-disabled-opacity)",
  {
    variants: {
      variant: {
        primary: "bg-accent !text-inverse hover:bg-accent-strong forced-colors:not-focus-visible:[outline:1px_solid_ButtonText]",
        secondary: "border-(length:--bl-control-border-width) border-border bg-surface-strong !text-foreground hover:border-border-strong hover:bg-surface-elevated",
        surface: "border-(length:--bl-control-border-width) border-border bg-surface !text-foreground hover:border-border-strong hover:bg-surface-strong",
        ghost: "!text-foreground hover:bg-accent-muted",
        danger: "bg-danger !text-inverse hover:brightness-110",
        dangerGhost: "!text-danger hover:bg-danger/10",
        inverse: "border-(length:--bl-control-border-width) border-white/25 bg-white/12 !text-white hover:bg-white/20",
        inversePrimary: "bg-white !text-media hover:bg-white/90 forced-colors:not-focus-visible:[outline:1px_solid_ButtonText]",
      },
      size: {
        sm: "min-h-(--bl-control-sm) px-[min(var(--bl-field-padding-x),4vw)] py-1.5 any-pointer-coarse:min-h-[max(var(--bl-control-sm),var(--bl-target-touch))] any-pointer-coarse:min-w-(--bl-target-touch)",
        md: "min-h-(--bl-control-lg) px-[min(var(--bl-control-padding-x),5vw)] py-2",
        lg: "min-h-(--bl-control-xl) px-[min(1.25rem,6.25vw)] py-2.5",
      },
    },
    defaultVariants: {
      variant: "secondary",
      size: "md",
    },
  },
);

export type ButtonProps = ComponentPropsWithoutRef<"button"> & VariantProps<typeof buttonVariants>;

export function Button({ className, size, variant, ...props }: ButtonProps) {
  return <button className={cn(buttonVariants({ size, variant }), className)} {...props} />;
}
