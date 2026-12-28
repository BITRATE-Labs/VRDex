"use client";

import { Check, Copy } from "lucide-react";
import { useState, type ReactNode } from "react";

import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";

export function CopyValueRow({
  className,
  compact = false,
  actionOnly = false,
  children,
  context,
  label,
  value,
  wrapUrlPath = false,
  showCopyTextOnMobile = false,
}: {
  className?: string;
  compact?: boolean;
  actionOnly?: boolean;
  children?: ReactNode;
  context?: string;
  label: string;
  value: string;
  wrapUrlPath?: boolean;
  showCopyTextOnMobile?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const copyLabel = copied ? `${label} copied` : `Copy ${label}`;
  const actionLabel = context ? `${copyLabel} for ${context}` : copyLabel;

  async function copyValue() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      setCopied(false);
    }
  }

  if (actionOnly) {
    const statusIcon = copied ? (
      <Check aria-hidden="true" className="size-4 shrink-0" />
    ) : (
      <Copy aria-hidden="true" className="size-4 shrink-0" />
    );
    return (
      <button
        aria-label={actionLabel}
        className={cn(buttonVariants({ size: "sm", variant: "secondary" }), "gap-2", className)}
        type="button"
        onClick={() => void copyValue()}
      >
        {children ?? statusIcon}
        {children ? statusIcon : <span className="min-w-0 truncate">{copyLabel}</span>}
      </button>
    );
  }

  const renderCopyButton = () => (
    <button
      aria-label={actionLabel}
      className={cn(buttonVariants({ size: "sm", variant: "ghost" }), "size-9 shrink-0 p-0")}
      title={actionLabel}
      type="button"
      onClick={() => void copyValue()}
    >
      {showCopyTextOnMobile ? (
        <span aria-hidden="true" className="text-xs sm:hidden">
          {copied ? "Copied" : "Copy"}
        </span>
      ) : null}
      {copied ? (
        <Check
          aria-hidden="true"
          className={cn("size-4", showCopyTextOnMobile && "max-sm:hidden")}
        />
      ) : (
        <Copy
          aria-hidden="true"
          className={cn("size-4", showCopyTextOnMobile && "max-sm:hidden")}
        />
      )}
    </button>
  );

  return (
    <div
      className={cn(
        "grid min-w-0 gap-1 border-t border-border py-3 first:border-t-0",
        compact ? "w-fit max-w-full" : undefined,
        className,
      )}
    >
      <span className="text-xs font-medium text-muted">{label}</span>
      <div className="flex min-w-0 items-center gap-1">
        <code
          className={cn(
            "min-w-0 break-all font-mono text-xs leading-5 text-foreground sm:text-sm",
            compact ? "flex-initial" : "flex-1",
          )}
          title={value}
        >
          {wrapUrlPath
            ? value.split(/(?<=[^/]\/)(?!\/)/).map((part, index) => (
                <span className="inline-block max-w-full align-top" key={index}>
                  {part}
                </span>
              ))
            : value}
        </code>
        {renderCopyButton()}
      </div>
    </div>
  );
}
