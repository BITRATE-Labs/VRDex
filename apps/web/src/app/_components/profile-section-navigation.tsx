"use client";

import type { ReactNode } from "react";
import { useFragmentBackFocus } from "./use-fragment-back-focus";
import { useProfileSectionReturn, type ProfileReturnSection } from "./use-profile-section-return";

export function ProfileSectionNavigation({ className, children, returnSection = "worlds" }: {
  className?: string;
  children: ReactNode;
  returnSection?: ProfileReturnSection;
}) {
  const nav = useFragmentBackFocus<HTMLElement>({ focusAfterNativeHash: true });
  useProfileSectionReturn(nav, returnSection);

  return <nav aria-label="Profile sections" className={className} ref={nav}>{children}</nav>;
}
