import { eventIntakeOperations, type EventIntakeOperation } from "@vrdex/api-contracts";
import { createEventIntakeCommands, eventIntakeErrorResponse } from "./event-intake-api";
import { fromJsonSchema } from "@modelcontextprotocol/server";
import { api, internal } from "@convex-generated-api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import {
  ApiEventWriteResponseSchema,
  type ApiScope,
  mcpOutputJsonSchemaForZodSchema,
  z,
} from "@vrdex/api-contracts";
import { convexAdminHttpClient } from "@/lib/server/convex-http";
import { type McpToolContext } from "./mcp-tool-context";
import {
  mcpWriteSecuritySchemes,
  hostedMcpPrincipal,
  mcpWriteUnauthorized,
} from "./mcp-tool-scopes";
import {
  mcpEventUpdateInputSchema,
  mcpEventCreateInputSchema,
  mcpEventWriteResultSchema,
} from "./mcp-tool-schemas";
import { type PublicEvent, publicUrlForRoutePath } from "./mcp-documents";
import {
  mcpJsonResult,
  mcpOutputSchema,
  mcpEventWriteIndeterminate,
  isMcpWriteDenied,
  mcpEventWriteDenied,
  mcpEventReadbackError,
} from "./mcp-tool-results";
import { ownerWriteMetadata, recordHostedMcpWriteInvocation } from "./mcp-tool-audit";

export function registerEventIntakeTools(context: McpToolContext) {
  const { adminConvex, recordNewWrite, registerTool, options } = context;

  for (const operation of Object.keys(eventIntakeOperations) as EventIntakeOperation[]) {
    const contract = eventIntakeOperations[operation];
    const readOnly = operation === "draft_get" || operation === "event_get";
    const toolName = `vrdex_event_intake_${operation}` as const;
    const scopes: ApiScope[] = [readOnly ? "mcp:read" : "mcp:write", "events:contribute"];
    registerTool(toolName, {
      title: toolName, description: `Event intake ${operation.replaceAll("_", " ")}.`,
      inputSchema: fromJsonSchema<Record<string, unknown>>(mcpOutputJsonSchemaForZodSchema(contract.input)), outputSchema: mcpOutputSchema<Record<string, unknown>>(contract.output),
      annotations: { readOnlyHint: readOnly, destructiveHint: operation === "event_retract", idempotentHint: readOnly || operation === "publish" },
      _meta: { securitySchemes: [{ type: "oauth2", scopes }] },
    }, async input => {
      const principal = hostedMcpPrincipal(options.authInfo, scopes);
      if (!principal) return { isError: true, content: [{ type: "text" as const, text: "User-scoped event contribution access required." }] };
      try {
        const client = adminConvex();
        const execute = createEventIntakeCommands({ actorUserId: principal.userId, actorSurface: "mcp", admin: {
          query: client.query.bind(client), mutation: client.mutation.bind(client),
          get action() {
            const actionClient = client.action ? client : convexAdminHttpClient();
            return actionClient.action!.bind(actionClient);
          },
        } });
        const structuredContent = toolName === "vrdex_event_intake_draft_get" || toolName === "vrdex_event_intake_event_get"
          ? await execute(operation, input)
          : await recordNewWrite(toolName, principal, input, () => execute(operation, input));
        if ("isError" in structuredContent && structuredContent.isError === true) return structuredContent;
        return { content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }], structuredContent };
      } catch (error) {
        const response = await eventIntakeErrorResponse(error).json();
        return { isError: true, content: [{ type: "text" as const, text: `${response.title}${response.detail ? `: ${response.detail}` : "."} Read the draft before retrying; replay publication with the same version and idempotency key.` }] };
      }
    });
  }
}

export function registerEventWriteTools(context: McpToolContext) {
  const { convex, adminConvex, principalFor, registerTool } = context;

  async function writeEvent(
    operation: "create" | "update",
    idempotencyKey: string,
    input: unknown,
    mutate: (metadata: ReturnType<typeof ownerWriteMetadata>) => Promise<z.infer<typeof ApiEventWriteResponseSchema>>,
  ) {
    const toolName = `vrdex_event_${operation}` as const;
    const principal = principalFor(toolName);
    if (principal === null) return mcpWriteUnauthorized(toolName);
    const metadata = ownerWriteMetadata(principal, idempotencyKey, input);
    const { idempotencyKeyHash } = metadata;
    let write: z.infer<typeof ApiEventWriteResponseSchema>;
    try {
      write = await mutate(metadata);
    } catch (error) {
      const denied = isMcpWriteDenied(error);
      await recordHostedMcpWriteInvocation({ idempotencyKeyHash, principal, result: denied ? "denied" : "indeterminate", toolName });
      if (!denied) return mcpEventWriteIndeterminate(operation);
      return operation === "create" ? mcpEventWriteDenied(error) : mcpEventWriteDenied();
    }

    const recordReadback = (result: "accepted" | "readback_warning") => recordHostedMcpWriteInvocation({
      idempotencyKeyHash, principal, result, targetEventId: write.eventId as Id<"events">, toolName,
    });
    let event: PublicEvent | null;

    try {
      event = await convex().query(api.events.getPublicBySlug, { slug: write.slug });
    } catch {
      await recordReadback("readback_warning");
      return mcpEventReadbackError(write);
    }

    if (event === null || event.id !== write.eventId) {
      await recordReadback("readback_warning");
      return mcpEventReadbackError(
        write,
        event === null
          ? "The saved event is not publicly readable yet."
          : "The public event readback did not match the saved event.",
      );
    }

    let result: ReturnType<typeof mcpJsonResult<z.infer<typeof mcpEventWriteResultSchema>>>;

    try {
      result = mcpJsonResult(mcpEventWriteResultSchema, {
        ...write,
        canonicalUrl: publicUrlForRoutePath(write.eventPath),
        event,
      });
    } catch {
      await recordReadback("readback_warning");
      return mcpEventReadbackError(write, "The saved event did not match the public response contract.");
    }
    await recordReadback("accepted");
    return result;
  }

  registerTool(
    "vrdex_event_create",
    {
      title: "Create VRDex Event",
      description:
        "Create and publish an event for a community owned by the signed-in VRDex user. This changes public data and requires explicit approval.",
      inputSchema: mcpEventCreateInputSchema,
      outputSchema: mcpOutputSchema(mcpEventWriteResultSchema),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      _meta: { securitySchemes: mcpWriteSecuritySchemes("vrdex_event_create") },
    },
    async ({ idempotencyKey, ...input }) => {
      return writeEvent("create", idempotencyKey, input, (metadata) =>
        adminConvex().mutation(internal.events.createCommunityEventForMcpOwner, { ...input, ...metadata }),
      );
    },
  );

  registerTool(
    "vrdex_event_update",
    {
      title: "Update VRDex Event",
      description:
        "Update an event owned through the signed-in VRDex user's community. Omitted fields are preserved; explicit nulls and empty arrays clear data. This changes public data and requires explicit approval.",
      inputSchema: mcpEventUpdateInputSchema,
      outputSchema: mcpOutputSchema(mcpEventWriteResultSchema),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      _meta: { securitySchemes: mcpWriteSecuritySchemes("vrdex_event_update") },
    },
    async ({ idempotencyKey, slug, update }) => {
      return writeEvent("update", idempotencyKey, { slug, update }, (metadata) =>
        adminConvex().mutation(internal.events.updateCommunityEventForMcpOwner, { ...update, currentSlug: slug, ...metadata }),
      );
    },
  );
}
