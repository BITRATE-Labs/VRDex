import { ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, MutationCtx } from "./_generated/server";
import { profileAtRoute } from "./_profileSlugs";
import {
  applyApiProfileUpdate,
  assertProfileEditNotSuppressed,
  assertSubmittedFieldsEditable,
  type ApiProfileUpdateInput,
  type ProfileEditSubject,
} from "./_profileUpdates";
import { assertProfileRevision } from "./profiles.inputs";

export async function requireProfileForEdit(db: DatabaseReader, slug: string) {
  const profile = await profileAtRoute(db, { slug });
  // Not-found, not a slug complaint. A slug no profile could have addresses no
  // profile, and the browser path answers the same way -- so the two do not
  // differ on a request neither can serve.
  if (profile === null) {
    throw new ConvexError({ code: "PROFILE_NOT_FOUND", message: "Profile was not found." });
  }
  return profile;
}

export async function applyProfileEdit(
  ctx: MutationCtx,
  profile: Doc<"profiles">,
  args: ApiProfileUpdateInput & { expectedUpdatedAt: number },
  editSubject: ProfileEditSubject,
  contributorUserId: Id<"users">,
) {
  assertProfileRevision(profile, args.expectedUpdatedAt);

  // Permission first, before anything that answers differently for a value
  // this writer may not read. The suppression lookup returns
  // `IDENTITY_SUPPRESSED` for a retracted name and refuses everything else by
  // field name, so running it ahead of the field check told any signed-in
  // caller which identities had asked to be suppressed -- submit guesses at a
  // profile whose aliases are private and read the answer off the reply.
  // `applyApiProfileUpdate` checks the same thing again over what it is about
  // to write; this is the earlier gate, not a replacement for it.
  assertSubmittedFieldsEditable(profile, args, editSubject);
  // Renaming is another way to reintroduce a retracted identity: an owner of some
  // other public profile could rename it to a name an accepted suppression
  // request covers, putting that identity straight back on public pages and in
  // search.
  await assertProfileEditNotSuppressed(ctx.db, profile, args);

  const now = Date.now();
  const applied = await applyApiProfileUpdate(ctx, {
    profile,
    input: args,
    subject: editSubject,
    contributorUserId,
    now,
  });
  return { ...applied, now };
}
