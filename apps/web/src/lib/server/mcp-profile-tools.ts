import { api, internal } from "@convex-generated-api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { ApiProfileWriteResponseSchema, z } from "@vrdex/api-contracts";
import { type HostedMcpPrincipal, type McpToolContext } from "./mcp-tool-context";
import { mcpWriteSecuritySchemes, mcpWriteUnauthorized } from "./mcp-tool-scopes";
import {
  mcpProfileUpdateInputSchema,
  mcpProfileSubmitInputSchema,
  mcpProfileWriteResultSchema,
} from "./mcp-tool-schemas";
import { type PublicProfile, publicUrlForRoutePath } from "./mcp-documents";
import {
  mcpJsonResult,
  mcpOutputSchema,
  mcpConvexErrorCode,
  mcpProfileWriteRejected,
  mcpProfileWriteIndeterminate,
  mcpProfileWriteDenied,
  mcpProfileClaimed,
  mcpProfileReadbackError,
} from "./mcp-tool-results";
import { ownerWriteMetadata, recordHostedMcpWriteInvocation } from "./mcp-tool-audit";

export function registerProfileWriteTools(context: McpToolContext) {
  const { adminConvex, convex, now, principalFor, contributeGranted, registerTool } = context;

  /**
   * Read the saved profile back publicly before reporting success.
   *
   * Same contract the event tools hold themselves to: an agent that is told a
   * write succeeded will move on, so "succeeded" has to mean the public surface
   * actually shows it. A readback failure is reported as a warning rather than a
   * failure, because the write itself did land and retrying would double it.
   */
  async function profileWriteResult(args: {
    idempotencyKeyHash: string;
    principal: HostedMcpPrincipal;
    toolName: "vrdex_profile_update" | "vrdex_profile_submit";
    write: z.infer<typeof ApiProfileWriteResponseSchema>;
  }) {
    const { idempotencyKeyHash, principal, toolName, write } = args;
    const targetProfileId = write.profileId as Id<"profiles">;

    // Nothing to read back, and that is the correct outcome rather than a
    // failure: an owner may edit a draft or opted-out profile, and demanding a
    // public readback there answers a successful write with an error.
    if (!write.publiclyViewable) {
      await recordHostedMcpWriteInvocation({
        idempotencyKeyHash,
        principal,
        result: "accepted",
        targetProfileId,
        toolName,
      });

      return mcpJsonResult(mcpProfileWriteResultSchema, {
        ...write,
        canonicalUrl: publicUrlForRoutePath(write.profilePath),
      });
    }

    let profile: PublicProfile | null;

    try {
      profile = await convex().query(api.profiles.getPublicBySlug, {
        slug: write.slug,
        now: now(),
      });
    } catch {
      await recordHostedMcpWriteInvocation({
        idempotencyKeyHash,
        principal,
        result: "readback_warning",
        targetProfileId,
        toolName,
      });
      return mcpProfileReadbackError(write);
    }

    if (profile === null || profile.id !== write.profileId) {
      await recordHostedMcpWriteInvocation({
        idempotencyKeyHash,
        principal,
        result: "readback_warning",
        targetProfileId,
        toolName,
      });
      return mcpProfileReadbackError(
        write,
        profile === null
          ? "The saved profile is not publicly readable yet."
          : "The public profile readback did not match the saved profile.",
      );
    }

    let result: ReturnType<typeof mcpJsonResult<z.infer<typeof mcpProfileWriteResultSchema>>>;

    try {
      result = mcpJsonResult(mcpProfileWriteResultSchema, {
        ...write,
        canonicalUrl: publicUrlForRoutePath(write.profilePath),
        profile,
      });
    } catch {
      await recordHostedMcpWriteInvocation({
        idempotencyKeyHash,
        principal,
        result: "readback_warning",
        targetProfileId,
        toolName,
      });
      return mcpProfileReadbackError(
        write,
        "The saved profile did not match the public response contract.",
      );
    }

    await recordHostedMcpWriteInvocation({
      idempotencyKeyHash,
      principal,
      result: "accepted",
      targetProfileId,
      toolName,
    });
    return result;
  }

  async function writeProfile(
    toolName: "vrdex_profile_update" | "vrdex_profile_submit",
    idempotencyKey: string,
    input: unknown,
    mutate: (metadata: ReturnType<typeof ownerWriteMetadata>) => Promise<z.infer<typeof ApiProfileWriteResponseSchema>>,
  ) {
    const principal = principalFor(toolName);
    if (principal === null) return mcpWriteUnauthorized(toolName);
    const metadata = ownerWriteMetadata(principal, idempotencyKey, input);
    const { idempotencyKeyHash } = metadata;
    let write: z.infer<typeof ApiProfileWriteResponseSchema>;
    try {
      write = await mutate(metadata);
    } catch (error) {
      const code = mcpConvexErrorCode(error);

      await recordHostedMcpWriteInvocation({
        idempotencyKeyHash,
        principal,
        // Any code at all means the mutation refused deliberately and wrote
        // nothing. Only an error the backend never classified leaves the
        // outcome unknown, and that is the one an agent must not retry.
        result: code === null ? "indeterminate" : "denied",
        toolName,
      });
      if (code === null) {
        return mcpProfileWriteIndeterminate(toolName === "vrdex_profile_update" ? "update" : "submission");
      }
      if (toolName === "vrdex_profile_update" && code === "PROFILE_CLAIMED") return mcpProfileClaimed();
      return code === "MCP_WRITE_DENIED"
        ? mcpProfileWriteDenied()
        : mcpProfileWriteRejected(error);
    }
    return await profileWriteResult({ idempotencyKeyHash, principal, toolName, write });
  }

  registerTool(
    "vrdex_profile_update",
    {
      title: "Update VRDex Profile",
      description:
        "Update a profile owned by the signed-in VRDex user, or an unclaimed profile as a community correction, which additionally requires profile:contribute. Read the profile first and send its updatedAt as expectedUpdatedAt; a stale one is refused. Omitted fields are preserved; sending outboundLinks replaces the whole list. This changes public data and requires explicit approval.",
      inputSchema: mcpProfileUpdateInputSchema,
      outputSchema: mcpOutputSchema(mcpProfileWriteResultSchema),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      _meta: { securitySchemes: mcpWriteSecuritySchemes("vrdex_profile_update") },
    },
    async ({ idempotencyKey, slug, update }) => {
      return writeProfile("vrdex_profile_update", idempotencyKey, { slug, update }, (metadata) =>
        adminConvex().mutation(internal.profiles.updateProfileForMcpActor, {
          ...update, contributeGranted, currentSlug: slug, ...metadata,
        }),
      );
    },
  );

  registerTool(
    "vrdex_profile_submit",
    {
      title: "Submit VRDex Community Profile",
      description:
        "Create and publish a community-sourced profile, left unclaimed and credited to the signed-in VRDex user. Search first: a duplicate submission creates a second profile. This changes public data and requires explicit approval.",
      inputSchema: mcpProfileSubmitInputSchema,
      outputSchema: mcpOutputSchema(mcpProfileWriteResultSchema),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      _meta: { securitySchemes: mcpWriteSecuritySchemes("vrdex_profile_submit") },
    },
    async ({ idempotencyKey, ...input }) => {
      return writeProfile("vrdex_profile_submit", idempotencyKey, input, (metadata) =>
        adminConvex().mutation(internal.profiles.submitCommunityProfileForMcpActor, { ...input, ...metadata }),
      );
    },
  );
}
