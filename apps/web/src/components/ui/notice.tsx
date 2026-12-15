import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentPropsWithoutRef } from "react";

import { cn } from "@/lib/cn";

export const noticeVariants = cva("rounded-panel border px-4 py-3 text-sm leading-6", {
  variants: {
    variant: {
      info: "border-[color:var(--basic-info-line)] bg-[var(--basic-info-soft)] text-[color:var(--basic-info-soft-foreground)]",
      dashed: "border-dashed border-border bg-surface text-muted",
      success: "border-[color:var(--basic-success-line)] bg-[var(--basic-success-soft)] text-[color:var(--basic-success-soft-foreground)]",
      warning: "border-[color:var(--basic-warning-line)] bg-[var(--basic-warning-soft)] text-[color:var(--basic-warning-soft-foreground)]",
      error: "border-[color:var(--basic-destructive-line)] bg-[var(--basic-destructive-soft)] text-[color:var(--basic-destructive-soft-foreground)]",
      inverse: "border-white/25 bg-white/14 text-white/78",
    },
  },
  defaultVariants: {
    variant: "info",
  },
});

export type NoticeProps = ComponentPropsWithoutRef<"div"> & VariantProps<typeof noticeVariants>;

export function Notice({ className, variant, ...props }: NoticeProps) {
  return <div className={cn(noticeVariants({ variant }), className)} {...props} />;
}
