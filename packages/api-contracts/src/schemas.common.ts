import * as z from "zod/v4";
import { absoluteOrRootRelativeUrl, absoluteUrl, timestampMs } from "./schemas.primitives";

export const ProfileTypeSchema = z
  .enum(["person", "community"])
  .meta({ description: "The public profile entity class." });

export const TrustLabelSchema = z
  .enum(["community_submitted", "unclaimed", "claimed_unverified", "claimed_verified"])
  .meta({ description: "The public trust and claim state shown for the profile." });

export const PublicClaimStateSchema = z
  .enum(["unclaimed", "claimed_unverified", "claimed_verified"])
  .meta({ description: "The public claim state without private owner account details." });

export const ProfilePublicationStateSchema = z
  .enum(["draft_private", "published"])
  .meta({ description: "Profile or event publication state for an authenticated owner inventory." });

export const ProfilePublicSurfacingStateSchema = z
  // `archived` is here because an owner can see it: a super admin may archive a
  // claimed profile, and the owner inventory then reports the state of a page
  // they still own. Leaving it out did not hide anything -- `apiJson` parses
  // this on the way out, so one archived profile threw the whole request.
  .enum(["public", "opted_out", "suppressed", "archived"])
  .meta({ description: "Profile public surfacing state for an authenticated owner inventory." });

export const ProfileCreationSourceSchema = z
  .enum(["self", "community", "concierge", "import", "moderator"])
  .meta({ description: "How the profile was originally created." });

export const PublicSourceTypeSchema = z
  .enum(["manual", "owner", "community", "partner", "import", "moderator", "ai_suggested", "contributor"])
  .meta({ description: "Public source or provenance class." });

export const PublicEventSourceTypeSchema = z
  .enum(["manual", "community", "partner", "import", "ai_suggested", "contributor"])
  .meta({ description: "Public event source class." });

export const SourceSummarySchema = z
  .object({
    label: z.string().optional(),
    sourceType: PublicSourceTypeSchema.optional(),
    submittedAt: timestampMs.optional(),
    updatedAt: timestampMs.optional(),
    url: absoluteUrl.optional(),
  })
  .passthrough()
  .meta({ description: "Public summary for community-submitted, imported, owner-authored, or reviewed data." });

export const PublicGenreSchema = z
  .object({
    displayLabel: z.string().optional(),
    displayName: z.string().min(1),
    featured: z.boolean().optional(),
    slug: z.string().optional(),
  })
  .passthrough()
  .meta({ description: "A public genre or taxonomy label." });

export const PublicOutboundLinkSchema = z
  .object({
    label: z.string().min(1),
    labelMode: z.enum(["automatic", "custom"]).optional(),
    destination: z.object({
      targetKey: z.string(),
      kind: z.enum(["vrchat_user", "vrchat_group", "discord_guild"]),
      entityId: z.string().optional(),
      name: z.string().optional(),
      artworkUrl: absoluteOrRootRelativeUrl.optional(),
      status: z.enum(["pending", "resolved", "unavailable", "invalid"]),
      observedAt: timestampMs.optional(),
    }).optional(),
    source: z.string().optional(),
    type: z.string().optional(),
    url: absoluteUrl,
  })
  .passthrough()
  .meta({ description: "A public outbound link." });

export const ApiSimpleErrorResponseSchema = z
  .object({
    error: z.string().min(1),
  })
  .meta({
    description: "Simple JSON error response.",
    id: "ApiSimpleErrorResponse",
  });

export const ApiProblemSchema = z
  .object({
    detail: z.string().optional(),
    instance: z.string().optional(),
    status: z.number().int().min(100).max(599),
    title: z.string().min(1),
    type: z.string().min(1),
  })
  .meta({
    description: "RFC 9457 problem details error response.",
    id: "ApiProblem",
  });
