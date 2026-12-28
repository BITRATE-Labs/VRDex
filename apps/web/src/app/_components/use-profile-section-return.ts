"use client";

import { useEffect, type RefObject } from "react";
import { createProfileReturnHistory, type ProfileReturnSection } from "./profile-return-history";
export type { ProfileReturnSection } from "./profile-return-history";

const trackSections = createProfileReturnHistory();

export function useProfileSectionReturn(nav: RefObject<HTMLElement | null>, section: ProfileReturnSection) {
  useEffect(() => trackSections(nav, section, true), [nav, section]);
}
