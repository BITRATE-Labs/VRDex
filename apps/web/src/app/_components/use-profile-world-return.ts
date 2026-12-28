"use client";

import { useEffect, type RefObject } from "react";
import { createProfileReturnHistory } from "./profile-return-history";

const trackWorlds = createProfileReturnHistory();

export function useProfileWorldReturn(nav: RefObject<HTMLElement | null>) {
  useEffect(() => trackWorlds(nav, "worlds", false), [nav]);
}
