import { type AuthInfo, type Tool, McpServer } from "@modelcontextprotocol/server";
import { internal } from "@convex-generated-api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { mcpJsonSchemaWithoutLegacyIds } from "@vrdex/api-contracts";
import { isClerkAPIResponseError } from "@clerk/nextjs/errors";
import { clerkClient } from "@clerk/nextjs/server";
import { convexAdminHttpClient, convexHttpClient } from "@/lib/server/convex-http";
import {
  completeMcpProfileMediaImport,
  completeMcpProfileMediaSubmissionImport,
} from "@/lib/server/profile-media-mcp-import";
import {
  mcpWriteToolNames,
  mcpWriteToolResourceScopes,
  mcpOwnedReadToolNames,
  mcpOwnedReadToolScopes,
  mcpReadToolMeta,
  hostedMcpPrincipal,
} from "./mcp-tool-scopes";
import { createMcpWriteRecorder } from "./mcp-tool-audit";

export type VrdexMcpConvexClient = Pick<ReturnType<typeof convexHttpClient>, "query">;
// `query` as well as `mutation` now: the owned-inventory read goes through an
// internal query, because the profiles it exists to reach are the ones the
// public query is right to hide.
export type VrdexMcpAdminConvexClient = Pick<ReturnType<typeof convexAdminHttpClient>, "mutation" | "query"> & Partial<Pick<ReturnType<typeof convexAdminHttpClient>, "action">>;

export type VrdexMcpServerOptions = {
  anonymousPublicReads?: boolean;
  authInfo?: AuthInfo;
  adminConvex?: VrdexMcpAdminConvexClient;
  convex?: VrdexMcpConvexClient;
  completeProfileMediaImport?: typeof completeMcpProfileMediaImport;
  completeProfileMediaSubmissionImport?: typeof completeMcpProfileMediaSubmissionImport;
  verifyContributorEmail?: (actorUserId: Id<"users">) => Promise<boolean>;
  now?: () => number;
};

export type HostedMcpPrincipal = {
  clientId: string;
  requestId: string;
  tokenId: string;
  userId: Id<"users">;
};

export function createMcpToolContext(
  options: VrdexMcpServerOptions,
  anonymousPublicReads: boolean,
  convex: () => VrdexMcpConvexClient,
  adminConvex: () => VrdexMcpAdminConvexClient,
) {
  const recordNewWrite = createMcpWriteRecorder(options);
  const completeProfileMediaImport =
    options.completeProfileMediaImport ?? completeMcpProfileMediaImport;
  const completeProfileMediaSubmissionImport =
    options.completeProfileMediaSubmissionImport ?? completeMcpProfileMediaSubmissionImport;
  const verifyContributorEmail = options.verifyContributorEmail ?? (async (actorUserId) => {
    const identity = await adminConvex().query(
      internal.profileMediaSubmissions.getMcpContributorIdentity,
      { actorUserId },
    );
    if (identity === null) return false;
    const client = await clerkClient();
    const user = await client.users.getUser(identity.clerkUserId).catch((error: unknown) => {
      if (isClerkAPIResponseError(error) && error.status === 404) return null;
      throw error;
    });
    if (user === null) return false;
    const primaryEmail = user.emailAddresses.find(
      (emailAddress) => emailAddress.id === user.primaryEmailAddressId,
    );
    return primaryEmail?.verification?.status === "verified";
  });
  const now = options.now ?? Date.now;
  const readToolMeta = mcpReadToolMeta(anonymousPublicReads);
  const principalFor = (toolName: (typeof mcpWriteToolNames)[number]) =>
    hostedMcpPrincipal(options.authInfo, ["mcp:write", mcpWriteToolResourceScopes[toolName]]);
  const ownedReadPrincipalFor = (toolName: (typeof mcpOwnedReadToolNames)[number]) =>
    hostedMcpPrincipal(options.authInfo, ["mcp:read", mcpOwnedReadToolScopes[toolName]]);
  // Passed to the mutation rather than checked here: whether the wider grant is
  // needed depends on who owns the target, which only the write can answer.
  const contributeGranted = options.authInfo?.scopes?.includes("profile:contribute") === true;
  const server = new McpServer({
    name: "vrdex",
    version: "0.5.0",
  });
  const advertisedTools: Tool[] = [];
  // The SDK enabled flag also blocks calls. Keep historical declaration callable,
  // and derive its omission from the same registration configurations.
  const registerTool = ((...args: Parameters<typeof server.registerTool>) => {
    const registered = server.registerTool(...args);
    const [name] = args;
    if (name !== "vrdex_media_submission_declare") {
      advertisedTools.push({
        name, title: registered.title, description: registered.description,
        inputSchema: mcpJsonSchemaWithoutLegacyIds({ type: "object", ...(registered.inputSchema?.["~standard"].jsonSchema.input({ target: "draft-2020-12" }) ?? { properties: {} }) }) as Tool["inputSchema"],
        ...(registered.outputSchema ? { outputSchema: registered.outputSchemaJson as Tool["outputSchema"] } : {}),
        annotations: registered.annotations, icons: registered.icons,
        execution: registered.execution, _meta: registered._meta,
      });
    }
    return registered;
  }) as typeof server.registerTool;
  return {
    options, convex, adminConvex, registerTool, readToolMeta, principalFor, ownedReadPrincipalFor,
    recordNewWrite, contributeGranted, verifyContributorEmail, now, completeProfileMediaImport,
    completeProfileMediaSubmissionImport, server, advertisedTools,
  };
}

export type McpToolContext = ReturnType<typeof createMcpToolContext>;
