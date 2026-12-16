import { createInterface } from "node:readline";
import { makeFunctionReference } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { fixture, slug } from "./event-sets-fixture";

// The browser test controls a single billed artist and a read-only anonymous visitor.
async function main() {
  const f = await fixture();
  await f.t.run(({ db }) => db.patch(f.eventId, { watchSurfaceEnabled: false, endAt: f.now - 1_000 }));
  const artist = f.as(f.noa);
  const queries = new Set(["eventSets:forLineup", "eventSets:getPublic", "eventSets:publicOnAir", "events:getPublicBySlug", "events:getHostAccess",
    "eventCorrections:getEventContributionAccess", "eventCorrections:getEventReportAccess"]);
  const mutations = new Set(["eventSets:publish", "eventSets:remove"]);
  const lines = createInterface({ input: process.stdin });
  console.log(JSON.stringify({ id: 0, ok: true }));
  for await (const line of lines) {
    const { id, type, name, args } = JSON.parse(line);
    try {
      let result;
      if (type === "snapshot") result = { staffPublic: await f.t.query(api.events.getPublicBySlug, { slug }) };
      else if (type === "visitor" && queries.has(name)) result = await f.t.query(makeFunctionReference<"query">(name), args);
      else if (type === "query" && queries.has(name)) result = await artist.query(makeFunctionReference<"query">(name), args);
      else if (type === "mutation" && mutations.has(name)) result = await artist.mutation(makeFunctionReference<"mutation">(name), args);
      else if (type === "readback") result = await f.detail();
      else throw Error("Unexpected fixture request " + name);
      console.log(JSON.stringify({ id, ok: true, result: result ?? null }));
    } catch (error) {
      console.log(JSON.stringify({ id, ok: false, error: { message: String(error) } }));
    }
  }
}
void main();
