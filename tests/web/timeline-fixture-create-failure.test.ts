import assert from "node:assert/strict";
import { createServer } from "node:http";
import { it } from "node:test";
import { withTimelineFixtureLease } from "../../apps/web/e2e/home-timeline-lease";
import { runTimelineFixture } from "./_timelineFixtureProbe";

it("an ambiguous create keeps the lease blocked when cleanup precedes its late commit", async () => {
  let records = 0;
  let cleanupObserved: number | undefined;
  let createRun: string | undefined;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as {
      runId: string;
    };
    if (request.method === "POST") {
      createRun = body.runId;
      // The client loses its response while the server-side create is pending.
      response.destroy();
    } else {
      assert.equal(request.method, "DELETE");
      assert.equal(body.runId, createRun);
      cleanupObserved = records;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ events: 0, profiles: 0, slots: 0 }));
      // An independent mutation commits after cleanup has already read zero.
      records = 8;
    }
  });
  await runTimelineFixture(
    {
      server,
      prefix: "timeline-create-failure-",
      specFile: "create.spec.ts",
      spec: `
      test('ambiguous create', async ({ timelineFixture }) => {
        throw new Error('body must not run after failed create');
      });
    `,
    },
    async ({ backend, output, status }) => {
      assert.deepEqual(status, [1, null], output);
      assert.match(createRun ?? "", /^playwright-timeline-/);
      assert.match(output, /apiRequestContext.post/);
      assert.match(output, /Timeline fixture cleanup also failed/);
      assert.equal(cleanupObserved, 0);
      assert.equal(records, 8);
      await assert.rejects(
        withTimelineFixtureLease(
          backend,
          async () => {
            assert.fail("next fixture entered alongside the late commit");
          },
          { timeoutMs: 100 },
        ),
        /Timeline fixture cleanup failed/,
      );
    },
  );
});

for (const committed of [false, true]) {
  it(`cleanup reset retries without releasing uncertain cleanup (committed=${committed})`, async () => {
    let records = 8;
    let deletes = 0;
    const server = createServer(async (request, response) => {
      for await (const _chunk of request) void _chunk;
      if (request.method === "POST") {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            eventIds: [],
            profileIds: [],
            slotIds: [],
            lineupEntryIds: [],
          }),
        );
      } else {
        assert.equal(request.method, "DELETE");
        if (++deletes === 1) {
          if (committed) records = 0;
          response.destroy();
          return;
        }
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            events: records,
            profiles: records ? 2 : 0,
            slots: records,
          }),
        );
        records = 0;
      }
    });
    await runTimelineFixture(
      {
        server,
        prefix: "timeline-cleanup-reset-",
        specFile: "cleanup.spec.ts",
        spec: `
        test('cleanup reset', async ({ timelineFixture }) => { void timelineFixture; });
      `,
      },
      async ({ backend, output, status }) => {
        assert.deepEqual(status, [committed ? 1 : 0, null], output);
        assert.equal(deletes, 2);
        if (committed)
          await assert.rejects(
            withTimelineFixtureLease(
              backend,
              async () => assert.fail("uncertain cleanup released its lease"),
              { timeoutMs: 100 },
            ),
            /Timeline fixture cleanup failed/,
          );
        else
          assert.equal(
            await withTimelineFixtureLease(backend, async () => true, {
              timeoutMs: 100,
            }),
            true,
          );
      },
    );
  });
}
