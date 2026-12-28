import Link from "next/link";
import type { ReactElement, ReactNode } from "react";

import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FieldText } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { PanelErrorBoundary } from "@/components/ui/panel-error-boundary";
import { Table, TableFrame, TableHead, TableHeaderCell } from "@/components/ui/table";
import { cn } from "@/lib/cn";

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;

export function DeveloperPanel({
  configurationMessage,
  errorMessage,
  children,
}: {
  configurationMessage: string;
  errorMessage: string;
  children: ReactNode;
}) {
  if (!convexUrl) {
    return <Notice className="leading-7" variant="dashed">{configurationMessage}</Notice>;
  }

  return <PanelErrorBoundary errorMessage={errorMessage}>{children}</PanelErrorBoundary>;
}

export function DeveloperFormCard({
  title,
  status,
  children,
}: {
  title: string;
  status: string | null;
  children: ReactNode;
}) {
  return (
    <Card surface="strong">
      <h2 className="text-2xl font-semibold">{title}</h2>
      {children}
      {status ? (
        <Notice className="mt-5" variant="dashed">
          {status}
        </Notice>
      ) : null}
    </Card>
  );
}

export function formatDate(value: number | undefined) {
  if (value === undefined) {
    return "Never";
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export function statusText(status: string) {
  return status === "revoked" ? "Revoked" : "Active";
}

export function DeveloperSignInCard({ children }: { children: string }) {
  return (
    <Card surface="strong">
      <h2 className="text-2xl font-semibold">Sign in required</h2>
      <p className="mt-3 text-sm leading-7 text-muted">{children}</p>
      <Link className={cn(buttonVariants({ size: "lg", variant: "primary" }), "mt-5")} href="/sign-in">
        Sign in
      </Link>
    </Card>
  );
}

export function DeveloperScopeFields({
  scopes,
  children,
}: {
  scopes: readonly { value: string; label: string }[];
  children: string;
}) {
  return (
    <fieldset className="grid gap-3">
      <legend className="text-sm font-medium">Scopes</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {scopes.map((scope) => (
          <label className="flex items-center gap-2 text-sm" key={scope.value}>
            <input
              className="size-4 rounded border-border accent-[var(--color-accent)]"
              defaultChecked={scope.value === "public:read"}
              name="scope"
              type="checkbox"
              value={scope.value}
            />
            <span>{scope.label}</span>
          </label>
        ))}
      </div>
      <FieldText>{children}</FieldText>
    </fieldset>
  );
}

export function DeveloperTable({
  title,
  emptyMessage,
  columns,
  children,
}: {
  title: string;
  emptyMessage: string;
  columns: readonly string[];
  children: ReactElement[];
}) {
  return (
    <Card surface="white">
      <h2 className="text-2xl font-semibold">{title}</h2>
      <div className="mt-5">
        {children.length === 0 ? (
          <p className="text-sm text-muted">{emptyMessage}</p>
        ) : (
          <TableFrame>
            <Table>
              <TableHead>
                <tr>
                  {columns.map((column) => <TableHeaderCell key={column}>{column}</TableHeaderCell>)}
                </tr>
              </TableHead>
              <tbody className="divide-y divide-border">{children}</tbody>
            </Table>
          </TableFrame>
        )}
      </div>
    </Card>
  );
}
