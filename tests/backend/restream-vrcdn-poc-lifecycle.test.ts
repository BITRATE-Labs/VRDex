import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, it, type TestContext } from "node:test";
import { setImmediate as flush } from "node:timers/promises";

import { ProgramController } from "../../workers/restream/live-control.mjs";
import { runPocTimeline } from "../../workers/restream/vrcdn-poc.mjs";

function startProof(t: TestContext, send = async () => "0 OK") {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events = new EventEmitter();
  const child = Object.assign(events, {
    stdout: Object.assign(new EventEmitter(), { destroy: t.mock.fn() }),
    stderr: Object.assign(new EventEmitter(), { destroy: t.mock.fn() }),
    kill: t.mock.fn((signal: string) => events.emit("close", null, signal)),
    unref: t.mock.fn(),
  });
  const { stdout } = child;
  const messages: string[] = [];
  const close = t.mock.fn();
  const createCommandClient = t.mock.fn(() => ({
    close,
    send(message: string) {
      messages.push(message);
      return send();
    },
  }));
  const result = runPocTimeline(
    {
      mode: "single-output-smoke",
      durationSeconds: 60,
      startupTimeoutSeconds: 10,
      outputIngestTarget: { redactValues: ["fixture-value"] },
    },
    [],
    { spawnProcess: () => child, createCommandClient },
  );

  async function progress(ms: number) {
    stdout.emit("data", Buffer.from(`out_time_ms=${ms * 1000}\n`));
    await flush();
  }

  return { child, result, progress, messages, createCommandClient, close };
}

describe("VRCDN proof output lifecycle", () => {
  it("observes a child error immediately and redacts the first failure even if close follows", async (t) => {
    const proof = startProof(t);
    proof.child.emit("error", new Error("spawn failed: fixture-value"));
    proof.child.emit("close", -1);

    await assert.rejects(proof.result, { message: "spawn failed: [REDACTED]" });
    assert.equal(proof.createCommandClient.mock.callCount(), 0);
  });

  it("fails a zero exit before any progress without waiting for startup timeout", async (t) => {
    const proof = startProof(t);
    proof.child.emit("close", 0);
    await assert.rejects(proof.result, /FFmpeg exited before/);
    assert.equal(proof.createCommandClient.mock.callCount(), 0);
    assert.equal(proof.child.kill.mock.callCount(), 0);
  });

  it("remembers close in the same turn as the first progress sample", async (t) => {
    const proof = startProof(t);
    proof.child.stdout.emit("data", "out_time_ms=1000000\n");
    proof.child.stderr.emit("data", "output refused fixture-value");
    proof.child.emit("close", 7);

    await assert.rejects(proof.result, { message: "ffmpeg exited with 7\noutput refused [REDACTED]" });
    assert.equal(proof.createCommandClient.mock.callCount(), 0);
    assert.equal(proof.child.kill.mock.callCount(), 0);
  });

  for (const { title, elapsed, code, error, sends } of [
    { title: "before initialization", elapsed: 1, code: 0, error: /exited before/, sends: 0 },
    { title: "before the hold switch", elapsed: 1000, code: 1, error: /ffmpeg exited with 1/, sends: 2 },
    { title: "before the source switch", elapsed: 20000, code: 0, error: /exited before/, sends: 4 },
  ]) {
    it(`stops waiting when FFmpeg exits ${title}`, async (t) => {
      const proof = startProof(t);
      await proof.progress(elapsed);
      proof.child.emit("close", code);
      await assert.rejects(proof.result, error);

      assert.equal(proof.child.stdout.listenerCount("data"), 1);
      await proof.progress(60000);
      t.mock.timers.runAll();
      assert.equal(proof.messages.length, sends);
      assert.equal(proof.close.mock.callCount(), 1);
      assert.equal(proof.child.kill.mock.callCount(), 0);
    });
  }

  it("bounds startup and retains its redacted diagnostic", async (t) => {
    const proof = startProof(t);
    proof.child.stderr.emit("data", "fixture-value");
    t.mock.timers.tick(10000);
    await assert.rejects(proof.result, /startup timeout[\s\S]*Last FFmpeg stderr:\n\[REDACTED\]$/);
    assert.equal(proof.createCommandClient.mock.callCount(), 0);
    assert.deepEqual(proof.child.kill.mock.calls[0].arguments, ["SIGTERM"]);
  });

  it("stops a still-running child that stalls during output scheduling", async (t) => {
    const proof = startProof(t);
    await proof.progress(1000);
    t.mock.timers.tick(240000);
    await assert.rejects(proof.result, /Timed out waiting for FFmpeg output to reach 20\.000s/);
    assert.equal(proof.child.kill.mock.callCount(), 1);
    assert.equal(proof.close.mock.callCount(), 1);
  });

  it("does not retry a failed control command after the client closes", async (t) => {
    const proof = startProof(t, async () => { throw new Error("connection ended"); });
    await proof.progress(1000);
    assert.equal(proof.messages.length, 2);
    proof.child.emit("close", 1);
    await assert.rejects(proof.result, /ffmpeg exited with 1/);
    t.mock.timers.tick(150);
    await flush();
    assert.equal(proof.messages.length, 2);
    assert.equal(proof.close.mock.callCount(), 1);
  });

  it("does not send to a closed client when an in-flight command fails late", async (t) => {
    const pending = Promise.withResolvers<string>();
    const proof = startProof(t, () => pending.promise);
    await proof.progress(1000);
    proof.child.emit("close", 2);
    await assert.rejects(proof.result, /ffmpeg exited with 2/);
    assert.equal(proof.close.mock.callCount(), 1);

    pending.reject(new Error("late command failure"));
    await flush();
    t.mock.timers.runAll();
    await flush();
    assert.equal(proof.messages.length, 2);
  });

  it("bounds the remaining output duration and shutdown margin after the last switch", async (t) => {
    const proof = startProof(t);
    await proof.progress(40000);
    assert.equal(proof.messages.length, 6);
    t.mock.timers.tick(49999);
    await flush();
    assert.equal(proof.child.kill.mock.callCount(), 0);
    t.mock.timers.tick(1);
    await assert.rejects(proof.result, /Timed out waiting for FFmpeg to finish/);
    assert.deepEqual(proof.child.kill.mock.calls.map((call) => call.arguments), [["SIGTERM"]]);
    assert.equal(proof.close.mock.callCount(), 1);
  });

  it("rejects clean closure before final command acknowledgements arrive", async (t) => {
    const lastReply = Promise.withResolvers<string>();
    let attempts = 0;
    const proof = startProof(t, async () => ++attempts <= 4 ? "0 OK" : lastReply.promise);
    await proof.progress(40000);
    assert.equal(proof.messages.length, 6);
    proof.child.emit("close", 0);
    lastReply.resolve("0 OK");
    await assert.rejects(proof.result, /FFmpeg exited before/);
    assert.equal(proof.close.mock.callCount(), 1);
    assert.equal(proof.child.kill.mock.callCount(), 0);
  });

  it("does not log a late successful response after cancellation", async () => {
    const pending = Promise.withResolvers<string>();
    const lifetime = new AbortController();
    const commandLog: unknown[] = [];
    const controller = new ProgramController(
      { send: () => pending.promise },
      { signal: lifetime.signal, commandLog },
    );
    const sending = controller.sendMap("streamselect@video-source", 2, "video-source-b");
    lifetime.abort(new Error("proof ended"));
    pending.resolve("0 OK");
    await assert.rejects(sending, /proof ended/);
    assert.deepEqual(commandLog, []);
  });

  it("escalates a missed termination and accepts the child's confirmed close", async (t) => {
    const proof = startProof(t);
    proof.child.kill.mock.mockImplementation((signal) =>
      signal === "SIGKILL" ? proof.child.emit("close", null, signal) : true,
    );
    t.mock.timers.tick(10000);
    await flush();
    assert.equal(proof.child.kill.mock.callCount(), 1);
    t.mock.timers.tick(3000);
    await assert.rejects(proof.result, /startup timeout/);
    assert.deepEqual(proof.child.kill.mock.calls.map((call) => call.arguments), [["SIGTERM"], ["SIGKILL"]]);
    assert.equal(proof.child.unref.mock.callCount(), 0);
  });

  it("releases pipe and process handles if even forced shutdown remains unconfirmed", async (t) => {
    const proof = startProof(t);
    proof.child.kill.mock.mockImplementation(() => true);
    const failure = assert.rejects(proof.result, /startup timeout/);
    for (const delay of [10000, 3000, 3000]) {
      t.mock.timers.tick(delay);
      await flush();
    }
    await failure;
    assert.deepEqual(proof.child.kill.mock.calls.map((call) => call.arguments), [["SIGTERM"], ["SIGKILL"]]);
    assert.equal(proof.child.stdout.destroy.mock.callCount(), 1);
    assert.equal(proof.child.stderr.destroy.mock.callCount(), 1);
    assert.equal(proof.child.unref.mock.callCount(), 1);
  });

  it("switches only at each output threshold and completes on successful exit", async (t) => {
    const proof = startProof(t);
    await proof.progress(749);
    assert.deepEqual(proof.messages, []);
    proof.child.stdout.emit("data", "out_time_ms=75");
    proof.child.stdout.emit("data", "0000\r\n");
    await flush();
    await proof.progress(19999);
    assert.equal(proof.messages.length, 2);
    await proof.progress(20000);
    await proof.progress(39999);
    assert.equal(proof.messages.length, 4);
    await proof.progress(40000);
    await proof.progress(60000);
    assert.equal(proof.close.mock.callCount(), 0);
    proof.child.emit("close", 0);

    const result = await proof.result;
    assert.deepEqual(proof.messages, [0, 1, 2].flatMap((index) => [
      `streamselect@video-source map ${index}`,
      `astreamselect@audio-source map ${index}`,
    ]));
    assert.equal(result.commandLog.length, 8);
    assert.equal(result.progressSampleCount, 7);
    assert.equal(result.finalOutputProgressMs, 60000);
    assert.equal(proof.child.kill.mock.callCount(), 0);
    assert.equal(proof.close.mock.callCount(), 1);
  });
});
