import { sanitizeEventMediaPublicLinks, type EventMediaPublicLinkInput } from "./_eventMediaControl";

type VrcdnOutputAccount = {
  key: string;
  label: string;
  credentialRef: string;
  ownerCommunityProfileId: string;
  authorizedCommunityProfileIds: string[];
  playbackLinks: EventMediaPublicLinkInput[];
};
export type PublicVrcdnOutputAccount = Pick<VrcdnOutputAccount, "key" | "label" | "playbackLinks">;

function accountField(value: unknown, limit: number): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= limit;
}
function communityIds(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 32 &&
    value.every((id) => typeof id === "string" && id.length > 0 && id.length <= 64)
  );
}
function validPlaybackLinks(playbackLinks: unknown): playbackLinks is unknown[] {
  if (!Array.isArray(playbackLinks) || playbackLinks.length > 8) return false;
  return playbackLinks.every(
    (link: unknown) =>
      link !== null &&
      typeof link === "object" &&
      "platform" in link &&
      "url" in link &&
      typeof link.url === "string" &&
      ["browser", "pc", "standalone"].includes(String(link.platform)) &&
      (!("label" in link) || typeof link.label === "string"),
  );
}

function accountBindings(entry: unknown) {
  if (!entry || typeof entry !== "object") return null;
  const record = entry as Record<string, unknown>;
  const {
    key,
    label,
    credentialRef,
    ownerCommunityProfileId,
    playbackLinks = [],
    authorizedCommunityProfileIds = [],
  } = record;
  if (
    !accountField(key, 64) ||
    !accountField(label, 80) ||
    !accountField(credentialRef, 256) ||
    !accountField(ownerCommunityProfileId, 64) ||
    !communityIds(authorizedCommunityProfileIds) ||
    !validPlaybackLinks(playbackLinks) ||
    Object.keys(record).some(
      (k) =>
        ![
          "key",
          "label",
          "credentialRef",
          "ownerCommunityProfileId",
          "authorizedCommunityProfileIds",
          "playbackLinks",
        ].includes(k),
    )
  )
    return null;
  return { key, label, credentialRef, ownerCommunityProfileId, authorizedCommunityProfileIds, playbackLinks };
}

// Deployment-owned entitlement bindings, like Twitch. There is deliberately no
// global fallback account: a secret reference alone never grants publication.
function registry(): VrcdnOutputAccount[] {
  const entries: unknown = JSON.parse(process.env.VRDEX_VRCDN_OUTPUT_ACCOUNTS_JSON ?? "[]");
  if (!Array.isArray(entries) || entries.length > 32) throw Error("Invalid VRCDN account configuration.");
  const accounts: VrcdnOutputAccount[] = [];
  for (const entry of entries as unknown[]) {
    const binding = accountBindings(entry);
    if (!binding) continue;
    const { key, label, credentialRef, ownerCommunityProfileId, authorizedCommunityProfileIds, playbackLinks } =
      binding;
    if (accounts.some((a) => a.key === key || a.credentialRef === credentialRef))
      throw Error("Duplicate VRCDN account configuration.");
    accounts.push({
      key,
      label,
      credentialRef,
      ownerCommunityProfileId,
      authorizedCommunityProfileIds,
      playbackLinks: sanitizeEventMediaPublicLinks(playbackLinks as EventMediaPublicLinkInput[]),
    });
  }
  return accounts;
}
function authorized(account: VrcdnOutputAccount, communityProfileId?: string) {
  return (
    communityProfileId !== undefined &&
    (account.ownerCommunityProfileId === communityProfileId ||
      account.authorizedCommunityProfileIds.includes(communityProfileId))
  );
}
export function getVrcdnOutputAccount(input: {
  communityProfileId?: string;
  key?: string;
  credentialRef?: string;
}): VrcdnOutputAccount {
  const account = registry().find(
    (account) =>
      authorized(account, input.communityProfileId) &&
      (input.key !== undefined
        ? account.key === input.key
        : input.credentialRef !== undefined && account.credentialRef === input.credentialRef),
  );
  if (!account || (input.credentialRef !== undefined && account.credentialRef !== input.credentialRef))
    throw Error("Output account is not authorized for this community.");
  return account;
}
export function listPublicVrcdnOutputAccounts(communityProfileId?: string): PublicVrcdnOutputAccount[] {
  try {
    return registry()
      .filter((account) => authorized(account, communityProfileId))
      .map(({ key, label, playbackLinks }) => ({ key, label, playbackLinks }));
  } catch {
    return [];
  }
}
