"use client";

import { EllipsisVertical } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { buttonVariants } from "@/components/ui/button";
import { PROFILE_SUGGESTION_LABEL, PROFILE_SUGGESTION_QUERY } from "@/lib/auth-copy";
import { cn } from "@/lib/cn";
import { profileClaimPath } from "@/lib/profile-claim";

export function CommunityProfileActions({ slug }: { slug: string }) {
  const [open, setOpen] = useState(false);
  const control = useRef<HTMLButtonElement>(null);
  const disclosure = useRef<HTMLDivElement>(null);
  const optionsId = useId();
  const optionClassName = cn(buttonVariants({ variant: "ghost", size: "sm" }), "flex min-h-11 justify-start");

  useEffect(() => {
    if (!open) return;
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !disclosure.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, [open]);

  return (
    <div
      ref={disclosure}
      className="absolute right-2 top-2 z-20"
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={event => {
        if (event.key === "Escape" && open) {
          setOpen(false);
          control.current?.focus();
        }
      }}
    >
      <button
        ref={control}
        type="button"
        aria-label="Club options"
        aria-expanded={open}
        aria-controls={optionsId}
        className={cn(buttonVariants({ size: "sm" }), "size-11 p-0")}
        onClick={() => setOpen(current => !current)}
      >
        <EllipsisVertical aria-hidden="true" className="size-5" />
      </button>
      <div id={optionsId} hidden={!open} className="absolute right-0 mt-1 w-max rounded-control border border-border bg-surface-elevated p-1 text-foreground shadow-lg">
        <Link className={optionClassName} href={profileClaimPath(slug, "profile")}>Claim profile</Link>
        <Link className={optionClassName} href={`/${slug}/edit${PROFILE_SUGGESTION_QUERY}`}>{PROFILE_SUGGESTION_LABEL}</Link>
      </div>
    </div>
  );
}
