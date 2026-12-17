"use client";

import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { Shield, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@convex-generated-api";
import { Button } from "@/components/ui/button";

type Placement = "account" | "header" | "gate";

function showAdminControl(placement: Placement, active: boolean, available: boolean) {
  if (placement === "header") return active;
  if (placement === "gate") return !active && available;
  return true;
}
export function AdminModeControl({ placement }: { placement: Placement }) {
  const { isAuthenticated } = useConvexAuth();
  const status = useQuery(api.adminMode.status, isAuthenticated ? {} : "skip");
  const setEnabled = useMutation(api.adminMode.setEnabled);
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  if (!status) return null;
  const active = status.expiresAt !== null;
  if (!showAdminControl(placement, active, status.available)) return null;

  async function toggle() {
    setPending(true);
    setFailed(false);
    try {
      await setEnabled({ enabled: !active });
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  if (placement === "header") {
    return (
      <Button
        aria-label="Turn off Admin mode"
        data-admin-mode-exit
        title={failed ? "Could not turn off Admin mode. Try again." : "Turn off Admin mode"}
        className="h-11 w-11 gap-1 border-amber-500/50 px-0 sm:w-auto sm:px-3"
        disabled={pending}
        onClick={() => void toggle()}
        type="button"
        variant="secondary"
      >
        <Shield aria-hidden="true" className="text-amber-700 dark:text-amber-300" size={16} />
        <span className="hidden md:inline">Admin mode on</span>
        <X aria-hidden="true" className="hidden md:inline" size={14} />
      </Button>
    );
  }
  if (placement === "gate") {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={pending} onClick={() => void toggle()}>
          Turn on Admin mode
        </Button>
        {failed ? <p role="alert">Could not turn on Admin mode.</p> : null}
      </div>
    );
  }
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-6">
      <h2 className="text-xl font-semibold">Admin mode</h2>
      {status.available ? (
        <Button disabled={pending} onClick={() => void toggle()} type="button" variant="secondary">
          {active ? "Turn off Admin mode" : "Turn on Admin mode"}
        </Button>
      ) : (
        <p className="text-sm text-muted">Admin mode unavailable for this session.</p>
      )}
      {failed ? <p role="alert">Could not change Admin mode.</p> : null}
    </section>
  );
}
