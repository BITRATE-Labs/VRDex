import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentPropsWithoutRef } from "react";

import { cn } from "@/lib/cn";

export const buttonVariants = cva(
  // `cursor-pointer` is explicit because Tailwind v4's preflight sets
  // `button { cursor: default }`, which v3 did not. Every `Button` in the app
  // lost its pointer on the v4 upgrade without rendering any differently — the
  // affordance simply stopped reading as clickable.
  // Keep the keyboard outline at full contrast from the first frame.
  "inline-flex cursor-pointer items-center justify-center rounded-control text-sm font-semibold transition-[background-color,border-color,color] duration-[160ms] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-strong forced-colors:focus-visible:[outline:2px_solid_Highlight] forced-colors:focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-60",
  {
    variants: {
      variant: {
        primary: "bg-accent !text-inverse hover:bg-accent-strong forced-colors:[outline:1px_solid_ButtonText]",
        secondary: "border border-border bg-surface-strong !text-foreground hover:border-border-strong hover:bg-surface-elevated",
        surface: "border border-border bg-surface !text-foreground hover:border-border-strong hover:bg-surface-strong",
        ghost: "!text-foreground hover:bg-accent-muted",
        danger: "bg-danger !text-inverse hover:brightness-110",
        dangerGhost: "!text-danger hover:bg-danger/10",
        inverse: "border border-white/25 bg-white/12 !text-white hover:bg-white/20",
        inversePrimary: "bg-white !text-media hover:bg-white/90 forced-colors:[outline:1px_solid_ButtonText]",
      },
      size: {
        sm: "px-3 py-2 pointer-coarse:min-h-11",
        md: "px-4 py-2.5",
        lg: "px-5 py-3",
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
