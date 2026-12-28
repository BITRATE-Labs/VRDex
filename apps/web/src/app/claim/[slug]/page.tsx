import { notFound } from "next/navigation";

import { ClaimFlow } from "./claim-flow";
import { PageContainer, PageShell } from "@/components/ui/page-shell";
import { Notice } from "@/components/ui/notice";
import { fetchClaimProfileBySlug } from "@/convex/server";
import { validClaimJourneyId } from "@/lib/claim-analytics";
import { parseClaimEntrySource, parseDiscordVerifyStatus } from "@/lib/profile-claim";

type ClaimProfile = NonNullable<
  Extract<Awaited<ReturnType<typeof fetchClaimProfileBySlug>>, { kind: "live" }>["profile"]
>;
function claimProfile(profile: ClaimProfile) {
  return {
    avatarAppearance:
      "avatarAppearance" in profile && profile.avatarAppearance
        ? profile.avatarAppearance
        : "mediaKit" in profile && profile.mediaKit?.avatarAppearance
          ? profile.mediaKit.avatarAppearance
          : undefined,
    avatarImageUrl:
      "avatarImageUrl" in profile && typeof profile.avatarImageUrl === "string"
        ? profile.avatarImageUrl
        : undefined,
    displayName: profile.displayName,
    hasPublicProfile: "hasPublicProfile" in profile ? profile.hasPublicProfile : true,
    profileId: "profileId" in profile && typeof profile.profileId === "string" ? profile.profileId : undefined,
    profileType: profile.profileType,
    slug: profile.slug,
  };
}
function first(value?: string | string[]) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function ClaimProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{
    source?: string | string[];
    discordVerify?: string | string[];
    discordOAuthReturn?: string | string[];
    analyticsJourneyId?: string | string[];
  }>;
}) {
  const [{ slug }, resolvedSearchParams] = await Promise.all([params, searchParams]);
  const result = await fetchClaimProfileBySlug(slug);

  const rawSource = first(resolvedSearchParams.source);
  const rawDiscordVerify = first(resolvedSearchParams.discordVerify);
  const rawAnalyticsJourneyId = first(resolvedSearchParams.analyticsJourneyId);
  const rawDiscordOAuthReturn = first(resolvedSearchParams.discordOAuthReturn);

  if (result.kind === "live" && result.profile === null) {
    notFound();
  }

  return (
    <PageShell className="py-6 sm:py-8">
      <PageContainer max="4xl">
        {result.kind === "live" && result.profile ? (
          <ClaimFlow
            discordJourneyRestored={rawDiscordOAuthReturn === "1" && validClaimJourneyId(rawAnalyticsJourneyId)}
            initialAnalyticsJourneyId={
              validClaimJourneyId(rawAnalyticsJourneyId) ? rawAnalyticsJourneyId : crypto.randomUUID()
            }
            reservedAnalyticsJourneyId={crypto.randomUUID()}
            profile={claimProfile(result.profile)}
            discordVerify={parseDiscordVerifyStatus(rawDiscordVerify)}
            source={parseClaimEntrySource(rawSource)}
          />
        ) : (
          <Notice variant="dashed">
            Profile claims are temporarily unavailable. Your profile has not been changed.
          </Notice>
        )}
      </PageContainer>
    </PageShell>
  );
}
