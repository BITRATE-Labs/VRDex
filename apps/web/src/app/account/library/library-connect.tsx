"use client";

import Link from "next/link";
import { useMutation } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { api } from "@convex-generated-api";
import type { Id } from "../../../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";

type Pair = { source: Window; origin: string; nonce: string };
type DeviceToken = { tokenValue: string; token: { id: Id<"apiTokens">; ownerUserId: string } };

function localRequest(event: MessageEvent): Pair | null {
  if (!event.source || event.source !== window.opener || window.parent !== window) return null;
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(event.origin)) return null;
  const { type, nonce } = event.data ?? {};
  if (type !== "wardrobe.request" || typeof nonce !== "string" || !/^[a-f0-9]{32}$/.test(nonce)) return null;
  return { source: event.source as Window, origin: event.origin, nonce };
}

function pairingCode(peer: Pair) {
  return peer.nonce.slice(0, 6).toUpperCase();
}

async function createConnection(peer: Pair) {
  const response = await fetch("/api/developer/tokens", {
    method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
    body: JSON.stringify({ label: `Wardrobe desktop ${pairingCode(peer)}`, scopes: ["wardrobe:sync"] }),
  });
  if (!response.ok) throw new Error("Connection failed");
  return await response.json() as DeviceToken;
}

function sendToOpener(peer: Pair, value: DeviceToken): Promise<"connected" | "unknown"> {
  return new Promise((resolve, reject) => {
    function finish(result: "connected" | "unknown" | "rejected") {
      clearTimeout(deadline);
      window.removeEventListener("message", received);
      if (result === "rejected") reject(new Error("Connection refused"));
      else resolve(result);
    }
    function received(event: MessageEvent) {
      if (event.source !== peer.source || event.origin !== peer.origin) return;
      if (event.data?.type !== "wardrobe.received" || event.data.nonce !== peer.nonce) return;
      finish(event.data.ok === true ? "connected" : "rejected");
    }
    // A lost acknowledgement can follow a successful desktop save.
    const deadline = window.setTimeout(() => finish("unknown"), 45_000);
    window.addEventListener("message", received);
    peer.source.postMessage({
      type: "wardrobe.authorized", nonce: peer.nonce, account: value.token.ownerUserId, token: value.tokenValue,
    }, peer.origin);
  });
}

export function LibraryConnect({ account, label }: { account: string; label: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [peer, setPeer] = useState<Pair | null>(null);
  const [phase, setPhase] = useState<"ready" | "pending" | "connected" | "cancelled" | "expired" | "failed" | "unknown">("ready");
  const revoke = useMutation(api.apiTokens.revokePersonalToken);

  useEffect(() => {
    if (!window.opener || phase !== "ready" || peer) return;
    function listen(event: MessageEvent) {
      const request = localRequest(event);
      if (request) setPeer(previous => previous ?? request);
    }
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [peer, phase]);

  useEffect(() => {
    if (!peer || phase !== "ready") return;
    dialog.current?.showModal();
    const expiry = window.setTimeout(() => setPhase("expired"), 120_000);
    return () => clearTimeout(expiry);
  }, [peer, phase]);

  async function allow() {
    if (!peer || phase !== "ready" || peer.source.closed) return;
    setPhase("pending");
    let token: DeviceToken | undefined;
    try {
      token = await createConnection(peer);
      if (token.token.ownerUserId !== account) throw new Error("Account changed");
      setPhase(await sendToOpener(peer, token));
    } catch {
      if (token) await revoke({ tokenId: token.token.id }).catch(() => undefined);
      setPhase("failed");
    }
  }

  if (!peer || phase === "cancelled") return null;
  const close = () => {
    setPhase("cancelled");
    // Each attempt opens a fresh window. Returning to the desktop stops
    // the old request without letting a delayed ping reopen it.
    if (phase === "ready" || phase === "expired") window.close();
  };
  const titles = {
    ready: "Connect Wardrobe", pending: "Connect Wardrobe", connected: "Wardrobe connected",
    failed: "Connection failed", unknown: "Check desktop", expired: "Request expired",
  };
  return (
    <dialog ref={dialog} data-ph-no-capture="" aria-labelledby="connect-title"
      className="m-auto w-[min(26rem,92vw)] rounded-panel border border-border bg-surface p-6 text-foreground backdrop:bg-black/60"
      onCancel={event => { if (phase === "pending") event.preventDefault(); else close(); }}>
      <h2 id="connect-title" className="text-xl font-semibold">
        {titles[phase]}
      </h2>
      <p className="mt-2 break-words text-sm text-muted">{label}</p>
      {phase === "ready" && (
        <>
          <p className="my-4 text-sm">Allow this desktop app to read and update your private items, pictures, fits and outfits. Connect only if the code matches.</p>
          <p className="rounded-control bg-background px-3 py-2 font-mono text-lg tracking-widest">{pairingCode(peer)}</p>
        </>
      )}
      {phase === "expired" && (
        <p className="mt-3 text-sm">Choose Connect to VRDex in the desktop app for a new code.</p>
      )}
      {(phase === "unknown" || phase === "connected") && (
        <p className="mt-3 text-sm">Wardrobe desktop {pairingCode(peer)}</p>
      )}
      <div className="mt-6 flex items-center justify-end gap-3">
        {phase === "ready" || phase === "pending" ? (
          <>
            <Button variant="ghost" disabled={phase === "pending"} onClick={close}>Cancel</Button>
            <Button variant="primary" disabled={phase === "pending"} onClick={allow}>
              {phase === "pending" ? "Connecting…" : "Connect"}
            </Button>
          </>
        ) : phase === "expired" ? (
          <Button onClick={close}>Return to Wardrobe</Button>
        ) : (
          <>
            <Link href="/developers/tokens" className="mr-auto text-sm underline">Manage access</Link>
            <Button onClick={close}>Close</Button>
          </>
        )}
      </div>
    </dialog>
  );
}
