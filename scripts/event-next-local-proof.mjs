import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { createCommandProof, createLocalProofMedia, syntheticInputs, startProofRelay } from './event-proof-fixtures.mjs';
import { verifyProgramPackets } from './event-proof-metrics.mjs';

// Synthetic control and local transport only; all media/runtime modules are packaged.
const directory = await mkdtemp(process.env.PROOF_DIRECTORY_PREFIX ?? '/tmp/event-next-proof-');
const begun = Date.now();
const compliance = { sourceConsent: 'accepted', destinationAuthority: 'accepted', providerRules: 'accepted', rightsClearedMedia: 'accepted' };
const configuration = {
  sessionDeadline: begun + 120000, mode: 'hold', policy: {},
  sources: ['a', 'b'].map(id => ({ id, type: 'vrcdn_link', publicUrl: `https://stream.vrcdn.live/live/proof-${id}.live.ts` })),
  slots: [{ slotKey: 'a', sourceId: 'a', startAt: begun - 60000, endAt: begun - 1000, available: true }, { slotKey: 'b', sourceId: 'b', startAt: begun + 90000, endAt: begun + 110000, available: true }],
  outputId: 'primary', outputs: [{ id: 'primary', type: 'vrcdn', credential: { secretRef: 'primary' }, compliance }],
};
const { sources, provider, providerRequests, relay, unavailable } = await startProofRelay(configuration);
const file = `${directory}/next.ts`;
const { receiver, renderer, outputs } = createLocalProofMedia(file, configuration);
let watchdog;
const proof = createCommandProof({
  configuration, renderer, outputs,
  inputs: syntheticInputs(undefined, relay),
  recordRendered: true,
});
const { worker, step, until, command, samples, acknowledgements, observations } = proof;
const mediaSamples = [];
async function sample(label, expected) {
  await proof.assertStableSource(label, expected, 1200);
  mediaSamples.push({ label, expected, outputMs: renderer.getState().outputMs });
}
async function next(type, expected) {
  const ack = await command(type);
  assert.equal(ack.outcome, expected === undefined ? 'failed' : 'succeeded');
  if (expected !== undefined) {
    assert.equal(ack.observedSourceId, expected);
    assert.equal(ack.renderedSourceId, expected);
  }
  return ack;
}
try {
  await sleep(300); await worker.start(); watchdog = setInterval(() => worker.watchdog(), 50);
  await until(() => outputs.getState().publishing && renderer.getState().outputMs > 1000);
  await sample('initial gap slate', null);
  await next('switch_next', undefined);
  assert.equal(worker.getState().mode, 'hold');
  await sample('failed Next keeps slate', null);
  unavailable.delete('b');
  await sample('late recovery does not publish failed target', null);
  await next('next_slot', 'b');
  assert(Date.now() < configuration.slots[1].startAt, 'explicit Next selected future B early');
  await sample('Next from gap publishes green B', 'b');
  const automatic = await command('set_automatic_mode');
  assert.equal(automatic.outcome, 'succeeded'); assert.equal(automatic.observedSourceId, null);
  await sample('automatic mode stays on gap slate before B boundary', null);
  await command('switch_source', 'a');
  await sample('manual expired A is red', 'a');
  configuration.slots[0].available = false;
  await next('switch_next', 'b');
  await sample('Next from unavailable current publishes green B', 'b');
  configuration.slots[0].available = true;
  await command('switch_source', 'a');
  await sample('manual A before removal is red', 'a');
  configuration.slots.shift();
  await next('next_slot', 'b');
  await sample('Next from removed current publishes green B', 'b');
  configuration.slots[0].startAt = begun - 60000;
  configuration.slots[0].endAt = begun - 1000;
  const afterLast = await command('set_automatic_mode');
  assert.equal(afterLast.observedSourceId, null);
  await next('next_slot', undefined);
  await sample('Next after last fails and keeps slate', null);
  configuration.slots[0].endAt = Date.now() + 60000;
  await next('switch_next', 'b');
  await sample('Next from slate joins current interval B', 'b');
  assert(proof.renewals > 0); assert(observations.length > 0);
  clearInterval(watchdog); await worker.stop(); receiver.kill('SIGINT');
  if (receiver.exitCode === null) await new Promise(resolve => receiver.once('exit', resolve));
  const probe = await verifyProgramPackets(file); assert(probe.maxGap < 0.2); assert(probe.maxGop <= 1.05);
  await writeFile(`${directory}/media-samples.json`, JSON.stringify(mediaSamples, null, 2));
  const colors = acknowledgements.filter(ack => ack.observedSourceId).map(ack => {
    // Sample during the stable window after this encoded acknowledgement.
    const sample = { sequence: ack.sequence, expected: ack.observedSourceId, outputMs: ack.outputMs + 500 };
    const rgb = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-ss', String(sample.outputMs / 1000), '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
    assert.equal(rgb.length, 3);
    if (sample.expected === 'a') assert(rgb[0] > 150 && rgb[1] < 60 && rgb[2] < 60, `red A sequence ${sample.sequence} pixels: ${[...rgb]}`);
    else assert(rgb[1] > 70 && rgb[0] < 60 && rgb[2] < 60, `green B sequence ${sample.sequence} pixels: ${[...rgb]}`);
    return { ...sample, rgb: [...rgb] };
  });
  const result = { passed: true, node: process.version, directory, elapsedMs: Date.now() - begun, renewals: proof.renewals, acknowledgements, observationCount: observations.length, mediaSamples, colors, providerRequests, maxPacketGapSeconds: probe.maxGap, maxGopSeconds: probe.maxGop, streams: probe.streams, limits: 'Packaged Node22 real controller/relay HTTP/decoder/renderer/encoder/sender; injected local control and provider DNS/transport plus local RTMP sink. Production HTTPS/SSRF defaults unchanged. No hosted/provider acceptance or new two-hour soak.' };
  await writeFile(`${directory}/observations.json`, JSON.stringify(observations, null, 2));
  await writeFile(`${directory}/result.json`, JSON.stringify(result, null, 2)); console.log(JSON.stringify(result));
} finally {
  clearInterval(watchdog); await worker.stop(); relay.stop(); provider.closeAllConnections(); provider.close(); receiver.kill('SIGKILL'); for (const child of sources) child.kill('SIGKILL');
  await writeFile(`${directory}/samples.json`, JSON.stringify(samples, null, 2));
  await writeFile(`${directory}/acknowledgements.json`, JSON.stringify(acknowledgements, null, 2));
}
