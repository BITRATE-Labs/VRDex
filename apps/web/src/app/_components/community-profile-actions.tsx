"use client";

import { EllipsisVertical } from "lucide-react";
import Link from "next/link";
import { useId, useRef } from "react";

import { buttonVariants } from "@/components/ui/button";
import { PROFILE_SUGGESTION_LABEL, PROFILE_SUGGESTION_QUERY } from "@/lib/auth-copy";
import { cn } from "@/lib/cn";
import { profileClaimPath } from "@/lib/profile-claim";

export function CommunityProfileActions({ slug, canClaim }: {
  slug: string;
  canClaim: boolean;
}) {
  const options = useRef<HTMLDivElement>(null);
  const optionsId = useId();
  const optionClassName = cn(buttonVariants({ variant: "ghost", size: "sm" }), "flex min-h-[44px] justify-start whitespace-normal text-left wrap-anywhere pointer-coarse:min-h-[44px]");

  return (
    <div
      className="absolute top-[8px] right-[8px] z-20"
      onBlur={event => {
        // WebKit briefly focuses <main> on a second click. Let the native popover handle that toggle.
        const next = event.relatedTarget;
        if (next instanceof HTMLElement && next.tabIndex >= 0 && !event.currentTarget.contains(next)) {
          options.current?.hidePopover();
        }
      }}
    >
      <button
        type="button"
        aria-label="Club options"
        popoverTarget={optionsId}
        className={cn(buttonVariants(), "size-[44px] p-0")}
        onClick={event => {
          // WebKit can leave focus outside a pointer-opened disclosure.
          event.currentTarget.focus({ preventScroll: true });
        }}
      >
        <EllipsisVertical aria-hidden="true" className="size-[20px]" />
      </button>
      <div
        ref={options}
        id={optionsId}
        popover="auto"
        className="fixed inset-[clamp(4px,4rem,100dvh_-_10rem_-_12px)_1rem_auto_auto] top-[clamp(4px,anchor(bottom,4rem),100dvh_-_10rem_-_12px)] right-[anchor(right,1rem)] m-0 mt-[4px] max-h-[min(10rem,100dvh_-_16px)] w-max max-w-[calc(100vw-3rem)] overflow-y-auto rounded-control border border-border bg-surface-elevated p-1 text-foreground shadow-lg"
      >
        <Link className={optionClassName} href={`/events/new?community=${encodeURIComponent(slug)}`}>Add event</Link>
        {canClaim ? (
          <>
            <Link className={optionClassName} href={profileClaimPath(slug, "profile")}>Claim profile</Link>
            <Link className={optionClassName} href={`/${slug}/edit${PROFILE_SUGGESTION_QUERY}`}>{PROFILE_SUGGESTION_LABEL}</Link>
          </>
        ) : null}
      </div>
    </div>
  );
}
