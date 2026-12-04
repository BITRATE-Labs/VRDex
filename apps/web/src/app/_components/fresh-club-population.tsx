"use client";

import { Activity } from "lucide-react";
import { useEffect, useState } from "react";

const freshnessMs = 6 * 60_000;

export function FreshClubPopulation({ population }: { population: { value: number; observedAt: number } }) {
  const { value, observedAt } = population;
  const [expiredAt, setExpiredAt] = useState<number>();
  const expiresAt = observedAt + freshnessMs;

  useEffect(() => {
    const timer = setTimeout(() => setExpiredAt(expiresAt), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt]);

  if (expiredAt === expiresAt) return null;
  return (
    <p className="flex items-center gap-2 text-sm font-medium">
      <Activity aria-hidden="true" className="size-4 shrink-0 text-accent" />
      {value.toLocaleString("en-US")} people in group instances
    </p>
  );
}
