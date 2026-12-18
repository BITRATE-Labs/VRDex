import { activeBrowserSessionSubjectOrNull } from "./_browserSessionAuthority";
import { resolveRequestedProfile } from "./_profileSlugs";
import { optionalEnv } from "./_supportEnv";
import type { MutationCtx } from "./_generated/server";
import { requireSupportBacklogHeadroom } from "./_supportIntake";
import { normalizeProfileInlineText } from "./_profileSubmissions";

export function optionalValue<T>(key: string, value: T | undefined): Record<string, T> {
  return value === undefined ? {} : { [key]: value };
}

export function optionalText(value: string | undefined, maxLength: number): string | undefined {
  const normalized = normalizeProfileInlineText(value ?? "");

  return normalized ? normalized.slice(0, maxLength) : undefined;
}

// Call after all input-only checks. Invalid submissions should spend no indexed reads.
export async function supportRequestContext(ctx: MutationCtx, rawSlug: string | undefined, topic: string) {
  const requested = resolveRequestedProfile(rawSlug, optionalEnv("SITE_URL"));
  const profileSlug = requested?.slug;
  const requester = (await activeBrowserSessionSubjectOrNull(ctx))?.subject;
  await requireSupportBacklogHeadroom(ctx.db, requester, topic);
  return { requested, profileSlug, requester };
}
