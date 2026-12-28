"use client";

import { api } from "@convex-generated-api";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { type FormEvent, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import { TableCell } from "@/components/ui/table";
import {
  DeveloperFormCard,
  DeveloperPanel,
  DeveloperScopeFields,
  DeveloperSignInCard,
  DeveloperTable,
  formatDate,
  statusText,
} from "../developer-panel";

const tokenScopes = [
  { value: "public:read", label: "Public reads" },
  { value: "mcp:read", label: "MCP reads" },
  { value: "time:parse", label: "Time parsing" },
  { value: "profile:read", label: "Profile reads" },
  { value: "profile:write", label: "Profile writes" },
  { value: "profile:contribute", label: "Community profile contributions" },
  { value: "community:read", label: "Community reads" },
  { value: "events:read", label: "Event reads" },
  { value: "events:write", label: "Event writes" },
  { value: "events:contribute", label: "Event contributions" },
  { value: "assets:read", label: "Asset reads" },
  { value: "assets:write", label: "Asset writes" },
  { value: "developer:read", label: "Developer reads" },
  { value: "developer:write", label: "Developer writes" },
] as const;

function expiresAtFromForm(value: FormDataEntryValue | null) {
  const days = Number(value);

  if (!Number.isFinite(days) || days <= 0) {
    return undefined;
  }

  return Date.now() + days * 86_400_000;
}

function ConnectedDeveloperTokensPanel() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const tokens = useQuery(
    api.apiTokens.listPersonalTokens,
    isAuthenticated ? { includeRevoked: true } : "skip",
  );
  const temporalAccess = useQuery(
    api.temporalParsing.getAccess,
    isAuthenticated ? {} : "skip",
  );
  const revokeToken = useMutation(api.apiTokens.revokePersonalToken);
  const formRef = useRef<HTMLFormElement>(null);
  const [createdTokenValue, setCreatedTokenValue] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function createToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    const scopes = formData.getAll("scope").map(String);
    const label = String(formData.get("label") ?? "");
    const expiresAt = expiresAtFromForm(formData.get("expiresInDays"));

    // Step-up authentication is gone, so a confirmation is what stops an
    // accidental click from minting a credential. It is not a security
    // boundary — ownership checks on the mutation are.
    if (
      !window.confirm(
        `Create the API token "${label || "Untitled"}"? The value is shown once.`,
      )
    ) {
      return;
    }

    setStatus(null);
    setCreatedTokenValue(null);

    setIsSubmitting(true);

    try {
      const response = await fetch("/api/developer/tokens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          label,
          scopes,
          ...(expiresAt === undefined ? {} : { expiresAt }),
        }),
      });
      const body = (await response.json()) as {
        code?: string;
        detail?: string;
        tokenValue?: string;
      };

      if (!response.ok || !body.tokenValue) {

        setStatus(body.detail ?? "Token creation failed.");
        return;
      }

      form.reset();
      setCreatedTokenValue(body.tokenValue);
      setStatus("Token created.");
    } catch {
      setStatus("Token creation failed.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function copyCreatedToken() {
    if (createdTokenValue === null) {
      return;
    }

    await navigator.clipboard.writeText(createdTokenValue);
    setStatus("Token copied.");
  }

  if (isLoading) {
    return <p className="text-sm text-muted">Loading account...</p>;
  }

  if (!isAuthenticated || tokens === null) {
    return (
      <DeveloperSignInCard>Developer tokens belong to a signed-in VRDex account.</DeveloperSignInCard>
    );
  }

  if (tokens === undefined) {
    return <p className="text-sm text-muted">Loading tokens...</p>;
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[0.86fr_1.2fr]">
      <DeveloperFormCard title="Create token" status={status}>
        <form
          className="mt-5 grid gap-4"
          onSubmit={createToken}
          ref={formRef}
        >
          <Field>
            Label
            <Input name="label" placeholder="Local MCP" required />
          </Field>

          <Field>
            Expires
            <Select defaultValue="" name="expiresInDays">
              <option value="">No expiry</option>
              <option value="30">30 days</option>
              <option value="90">90 days</option>
              <option value="365">1 year</option>
            </Select>
          </Field>

          <DeveloperScopeFields
            scopes={tokenScopes.filter((scope) => scope.value !== "time:parse" || (
              temporalAccess?.allowed === true && temporalAccess.emailVerified
            ))}
          >
            Select only the access this token needs.
          </DeveloperScopeFields>

          <Button disabled={isSubmitting} size="lg" type="submit" variant="primary">
            Create token
          </Button>
        </form>

        {createdTokenValue ? (
          <div className="mt-5 grid gap-3 rounded-control border border-border bg-surface px-4 py-4">
            <p className="text-sm font-medium">Token value</p>
            <Input readOnly value={createdTokenValue} />
            <Button disabled={isSubmitting} type="button" onClick={copyCreatedToken}>
              Copy token
            </Button>
          </div>
        ) : null}
      </DeveloperFormCard>

      <DeveloperTable
        title="Personal tokens"
        emptyMessage="No tokens yet."
        columns={["Label", "Status", "Scopes", "Last used", "Expires", "Action"]}
      >
        {tokens.map((token) => (
          <tr key={token.id}>
            <TableCell>
              <div className="font-medium">{token.label}</div>
              <div className="mt-1 font-mono text-xs text-muted">{token.tokenPrefix}</div>
            </TableCell>
            <TableCell>{statusText(token.status)}</TableCell>
            <TableCell className="max-w-56 font-mono text-xs leading-5">
              {token.scopes.join(", ")}
            </TableCell>
            <TableCell>{formatDate(token.lastUsedAt)}</TableCell>
            <TableCell>{formatDate(token.expiresAt)}</TableCell>
            <TableCell>
              <Button
                disabled={isSubmitting || token.status === "revoked"}
                size="sm"
                type="button"
                variant="secondary"
                onClick={async () => {
                  if (!window.confirm(`Revoke ${token.label}?`)) {
                    return;
                  }

                  setIsSubmitting(true);

                  try {
                    await revokeToken({
                      tokenId: token.id,
                      reason: "Revoked from developer token dashboard.",
                    });
                    setStatus("Token revoked.");
                  } catch {
                    setStatus("Token revocation failed.");
                  } finally {
                    setIsSubmitting(false);
                  }
                }}
              >
                Revoke
              </Button>
            </TableCell>
          </tr>
        ))}
      </DeveloperTable>
    </div>
  );
}

export function DeveloperTokensPanel() {
  return (
    <DeveloperPanel
      configurationMessage="Convex is not configured in this environment, so developer tokens are unavailable."
      errorMessage="Developer tokens are temporarily unavailable."
    >
      <ConnectedDeveloperTokensPanel />
    </DeveloperPanel>
  );
}
