import { fromJsonSchema } from "@modelcontextprotocol/server";
import {
  ApiEventWriteResponseSchema,
  ApiProfileWriteResponseSchema,
  mcpOutputJsonSchemaForZodSchema,
  z,
} from "@vrdex/api-contracts";
import { createHash } from "node:crypto";
import { isRecord } from "./mcp-tool-scopes";
import { mcpProfileMediaSubmitInputSchema } from "./mcp-tool-schemas";

type ResponseSchema<T> = z.ZodType<T>;

export function boundedLimit(value: number | undefined, fallback: number, max: number) {
  return Math.max(1, Math.min(value ?? fallback, max));
}

export function mcpJsonResult<T>(schema: ResponseSchema<T>, value: unknown) {
  const structuredContent = schema.parse(value);

  return {
    content: [{ type: "text" as const, text: JSON.stringify(structuredContent, null, 2) }],
    structuredContent,
  };
}

export function mcpOutputSchema<T>(schema: ResponseSchema<T>) {
  return fromJsonSchema<T>(mcpOutputJsonSchemaForZodSchema(schema));
}

export function mcpNotFound(resourceName: string, slug: string) {
  return {
    content: [{ type: "text" as const, text: `${resourceName} was not found for slug "${slug}".` }],
    isError: true as const,
  };
}

export function mcpPublicReadUnavailable(operation: string) {
  return {
    content: [
      {
        type: "text" as const,
        text: `VRDex public data is temporarily unavailable for ${operation}. Try again later.`,
      },
    ],
    isError: true as const,
  };
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }

  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }

  return JSON.stringify(value) ?? "null";
}

export function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

const submissionRefusals = new Map<string, string>([
  ["MEDIA_TARGET_UNAVAILABLE", "The target profile is unavailable for media contribution."],
  ["MCP_MEDIA_TARGET_UNAVAILABLE", "The target profile is unavailable for media contribution."],
  ["MEDIA_TARGET_CLAIMED", "The public profile is claimed, so its owner manages profile media."],
  ["MCP_MEDIA_TARGET_CLAIMED", "The public profile is claimed, so its owner manages profile media."],
  ["MEDIA_PLACEMENT_INVALID", "The public profile is not a person. This contribution tool accepts person profile images only."],
  ["MCP_MEDIA_TARGET_TYPE", "The public profile is not a person. This contribution tool accepts person profile images only."],
  ["MCP_MEDIA_PROFILE_CHANGED", "The profile changed after it was read. Read it again and submit with its current updatedAt and a new idempotency key."],
  ["MCP_MEDIA_EMAIL_UNVERIFIED", "A verified-email VRDex account is required for media contributions."],
  ["MCP_MEDIA_DISABLED", "Profile media contributions are not enabled."],
  ["MCP_MEDIA_IDEMPOTENCY_CONFLICT", "That idempotency key was already used for a different media submission request."],
  ["MCP_MEDIA_OPEN_USER_LIMIT", "Your open media submission limit is full. Wait for review or expiry before submitting another image."],
  ["MCP_MEDIA_OPEN_PROFILE_LIMIT", "That profile's open media submission limit is full. Wait for review or expiry before submitting another image."],
  ["MCP_MEDIA_USER_DAILY_LIMIT", "Your daily media submission limit has been reached."],
  ["MCP_MEDIA_PROFILE_DAILY_LIMIT", "That profile's daily media submission limit has been reached."],
  ["MCP_MEDIA_COOLDOWN", "Media submissions are temporarily rate limited. Wait before trying a new request."],
  ["MCP_MEDIA_IMPORT_DUPLICATE", "That image was already submitted or published for this profile. Use a different image and a new idempotency key."],
  ["MCP_MEDIA_IMPORT_OVERSIZED", "The source image exceeds the profile media size limit. Use a smaller image and a new idempotency key."],
  ["MCP_MEDIA_IMPORT_UNSAFE", "The source image contains unsafe SVG content. Use a safe still image and a new idempotency key."],
  ["MCP_MEDIA_IMPORT_UNSUPPORTED", "The source is not a supported valid still image. Use a PNG, JPEG, WebP, or safe SVG and a new idempotency key."],
  ["MCP_MEDIA_IMPORT_UNREACHABLE", "VRDex could not retrieve the public HTTPS source image. Check the URL and use a new idempotency key."],
  ["MCP_MEDIA_STORAGE_UNAVAILABLE", "Profile media storage is temporarily unavailable. Check status before retrying with a new idempotency key."],
  ["MCP_MEDIA_STORAGE_WRITE_FAILED", "Profile media storage is temporarily unavailable. Check status before retrying with a new idempotency key."],
]);

export function mcpMediaSubmissionRefusalText(code: string | null | undefined) {
  return submissionRefusals.get(code ?? "")
    ?? "VRDex rejected the profile media submission. Correct the target, source image, credit, or contribution limits before using a new idempotency key.";
}

export function normalizeMcpMediaSubmissionRequest(
  input: Omit<z.infer<typeof mcpProfileMediaSubmitInputSchema>, "idempotencyKey">,
) {
  const inline = (value: string | undefined) => {
    const normalized = value?.trim().replace(/\s+/gu, " ");
    return normalized ? normalized : undefined;
  };
  const credit = inline(input.credit)!;
  const creditUrl = inline(input.creditUrl);
  const label = inline(input.label);
  const altText = inline(input.altText);
  const contributorNote = inline(input.contributorNote);

  return {
    slug: input.slug,
    sourceUrl: new URL(input.sourceUrl).toString(),
    credit,
    ...(creditUrl === undefined ? {} : { creditUrl: new URL(creditUrl).href }),
    ...(label === undefined ? {} : { label }),
    ...(altText === undefined ? {} : { altText }),
    ...(contributorNote === undefined ? {} : { contributorNote }),
    expectedUpdatedAt: input.expectedUpdatedAt,
  };
}

export function mcpEventWriteIndeterminate(operation: "create" | "update") {
  return {
    content: [{
      type: "text" as const,
      text: `The VRDex event ${operation} request did not complete cleanly, and the server may already have accepted the mutation. Do not retry automatically; inspect the target event or replay only with the same idempotency key after operator review.`,
    }],
    isError: true as const,
  };
}

export function isMcpWriteDenied(error: unknown) {
  return isRecord(error) && isRecord(error.data) && error.data.code === "MCP_WRITE_DENIED";
}

export function mcpConvexErrorCode(error: unknown) {
  if (isRecord(error) && isRecord(error.data) && typeof error.data.code === "string")
    return error.data.code;
  // Hosted Convex can omit errorData while retaining the serialized ConvexError
  // in its message. Decode only that envelope, never relay the message or stack.
  const match = error instanceof Error && error.message.match(
    /^\[Request ID: [^\]\r\n]+\] Server Error(?: |\r?\n)Uncaught ConvexError: (\{[^\r\n]*\})(?:\r?\n|$)/,
  );
  if (!match) return null;
  try {
    const data: unknown = JSON.parse(match[1]);
    return isRecord(data) && typeof data.code === "string" ? data.code : null;
  } catch {
    return null;
  }
}

function mcpConvexErrorMessage(error: unknown) {
  return isRecord(error) && isRecord(error.data) && typeof error.data.message === "string"
    ? error.data.message
    : null;
}

/**
 * Relay a refusal the agent can act on.
 *
 * The backend already decided which codes are worth naming; anything else
 * arrives as `MCP_WRITE_DENIED` and falls through to the generic text. Without
 * this an over-length headline and an unwritable profile read identically, and
 * the agent retries the one it could have fixed.
 */
export function mcpProfileWriteRejected(error: unknown) {
  const message = mcpConvexErrorMessage(error);

  return {
    content: [{
      type: "text" as const,
      text: message === null
        ? "VRDex rejected the profile write. Do not retry the mutation automatically."
        : `VRDex rejected the profile write. ${message} Correct the request before trying again.`,
    }],
    isError: true as const,
  };
}

export function mcpEventWriteDenied(error?: unknown) {
  const message = mcpConvexErrorMessage(error);

  return {
    content: [{
      type: "text" as const,
      text: message === null
        ? "VRDex rejected the event write. Confirm the event input, idempotency key, and durable community ownership before trying a corrected request."
        : `VRDex rejected the event write. ${message} Correct the request before trying again.`,
    }],
    isError: true as const,
  };
}

export function mcpEventReadbackError(
  write: z.infer<typeof ApiEventWriteResponseSchema>,
  detail?: string,
) {
  const suffix = detail === undefined ? "" : ` ${detail}`;

  return {
    content: [{
      type: "text" as const,
      text: `VRDex accepted the event write for slug "${write.slug}", but public readback did not complete cleanly.${suffix} Do not retry the mutation automatically; inspect the saved event first.`,
    }],
    isError: true as const,
  };
}

export function mcpProfileWriteIndeterminate(operation: "update" | "submission") {
  return {
    content: [{
      type: "text" as const,
      text: `The VRDex profile ${operation} request did not complete cleanly, and the server may already have accepted the mutation. Do not retry automatically; read the profile back or replay only with the same idempotency key after operator review.`,
    }],
    isError: true as const,
  };
}

export function mcpProfileWriteDenied() {
  return {
    content: [{
      type: "text" as const,
      text: "VRDex rejected the profile write. Confirm the slug, the field values, and that the profile is one you own or that is still unclaimed before trying a corrected request.",
    }],
    isError: true as const,
  };
}

// The claimed and suppressed refusals reuse the sentences already approved for
// the browser path verbatim, and add only the no-retry clause the event write
// tools already carry. New public-facing sentences need sign-off; these are not
// new ones.
export function mcpProfileClaimed() {
  return {
    content: [{
      type: "text" as const,
      text: "This profile has been claimed, so only its owner can edit it. Do not retry the mutation automatically.",
    }],
    isError: true as const,
  };
}

export function mcpProfileReadbackError(
  write: z.infer<typeof ApiProfileWriteResponseSchema>,
  detail?: string,
) {
  const suffix = detail === undefined ? "" : ` ${detail}`;

  return {
    content: [{
      type: "text" as const,
      text: `VRDex accepted the profile write for slug "${write.slug}", but public readback did not complete cleanly.${suffix} Do not retry the mutation automatically; read the saved profile first.`,
    }],
    isError: true as const,
  };
}
