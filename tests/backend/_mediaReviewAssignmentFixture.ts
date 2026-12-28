import { convexTest } from "convex-test";
import {
  enableMediaSubmissions,
  modules,
  schema,
  seed,
  createAndUpload,
  assignMediaReview,
} from "./_mediaReviewFixture";

process.env.VRDEX_CONTRIBUTION_BATCHES_ENABLED = "true";
enableMediaSubmissions();
export async function fixture() {
  const t = convexTest({ schema, modules });
  const s = await seed(t);
  const { intent } = await createAndUpload(t, s);
  const ids = await t.run(async (ctx) => {
    const grant = (await ctx.db.query("accountFeatureGrants").first())!;
    await ctx.db.patch(grant._id, { feature: "media_reviewer" });
    const { batchId, assignmentId } = await assignMediaReview(ctx.db, s, intent);
    return { batchId, assignmentId, grantId: grant._id };
  });
  return { t, s, intent, ...ids, actor: t.withIdentity(s.moderatorIdentity) };
}
