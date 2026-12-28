import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { createCommandProof, createLocalProofMedia, syntheticInputs, startProofRelay } from './event-proof-fixtures.mjs';
import { verifyProgramPackets } from './event-proof-metrics.mjs';

// Synthetic control and local transport only; all media/runtime modules are packaged.
const directory = await mkdtemp(process.env.PROOF_DIRECTORY_PREFIX ?? '/tmp/event-relay-proof-');
const begun = Date.now();
const compliance = { sourceConsent: 'accepted', destinationAuthority: 'accepted', providerRules: 'accepted', rightsClearedMedia: 'accepted' };
const configuration = {
  sessionDeadline: begun + 120000, mode: 'automatic', policy: {},
  sources: ['a', 'b'].map(id => ({ id, type: 'vrcdn_link', publicUrl: `https://stream.vrcdn.live/live/proof-${id}.live.ts` })),
  slots: [{ slotKey: 'a', sourceId: 'a', startAt: begun - 1000, endAt: begun + 90000, available: true }, { slotKey: 'b', sourceId: 'b', startAt: begun + 100000, available: true }],
  outputId: 'primary', outputs: [{ id: 'primary', type: 'vrcdn', credential: { secretRef: 'primary' }, compliance }],
};
const { sources, provider, providerRequests, relay, unavailable } = await startProofRelay(configuration);
for (let i = 0; i < 70; i++) {
  const source = { id: `historical-${i}`, type: 'vrcdn_link', publicUrl: `https://stream.vrcdn.live/live/history-${i}.live.ts` };
  relay.retainSources([source]); relay.resolveSource(source);
}
relay.retainSources([]);
const file = `${directory}/relay.ts`;
const { receiver, renderer, outputs } = createLocalProofMedia(file, configuration);
let watchdog;
const proof = createCommandProof({
  configuration, renderer, outputs,
  inputs: syntheticInputs(undefined, relay),
});
const { worker, step, until, command, samples, acknowledgements, observations } = proof;
try {
  await sleep(300); await worker.start(); watchdog = setInterval(() => worker.watchdog(), 50);
  await until(() => renderer.getState().renderedSourceId === 'a' && outputs.getState().publishing);
  const oldRoute = relay.resolveSource(configuration.sources[0]);
  configuration.sources[0].publicUrl = 'https://stream.vrcdn.live/live/proof-a-v2.live.ts';
  await until(() => providerRequests.some(request => request.path.includes('proof-a-v2')) && renderer.getState().renderedSourceId === 'a' && outputs.getState().publishing);
  assert.equal((await fetch(oldRoute)).status, 404);
  const currentConnections = providerRequests.filter(request => request.path.includes('proof-a')).length;
  const failureBegan = Date.now();
  const failed = await command('switch_source', 'b');
  assert.equal(failed.outcome, 'failed');
  assert.equal(worker.getState().current.sourceId, 'a'); assert.equal(worker.getState().mode, 'automatic');
  assert(samples.filter(sample => sample.at >= failureBegan).every(sample => sample.source === 'a'), 'healthy A remains published throughout failed B preparation');
  assert.equal(providerRequests.filter(request => request.path.includes('proof-a')).length, currentConnections, 'current HTTP stream survives repeated warm-target reconciliation');
  unavailable.delete('b');
  const recoveryUntil = Date.now() + 4000;
  while (Date.now() < recoveryUntil) { await step(); assert.equal(renderer.getState().renderedSourceId, 'a', 'late B recovery cannot publish failed target'); }
  const retried = await command('switch_source', 'b');
  assert.equal(retried.outcome, 'succeeded'); assert.equal(retried.observedSourceId, 'b');
  configuration.sources[0].publicUrl = 'https://stream.vrcdn.live/live/proof-a-v2.live.ts';
  const returned = await command('set_automatic_mode');
  assert(providerRequests.some(request => request.path.includes('proof-a-v2')));
  assert.equal(returned.outcome, 'succeeded'); assert.equal(returned.observedSourceId, 'a');
  assert.equal(worker.getState().mode, 'automatic');
  await command('switch_source', 'b');
  configuration.slots[0].endAt = Date.now() - 1000;
  const gap = await command('set_automatic_mode');
  assert.equal(gap.outcome, 'succeeded'); assert.equal(gap.observedSourceId, null);
  assert.equal(renderer.getState().renderedSourceId, undefined);
  assert(proof.renewals > 0); assert(observations.length > 0);
  clearInterval(watchdog); await worker.stop(); receiver.kill('SIGINT');
  if (receiver.exitCode === null) await new Promise(resolve => receiver.once('exit', resolve));
  const probe = await verifyProgramPackets(file); assert(probe.maxGap < 0.2); assert(probe.maxGop <= 1.05);
  const result = { passed: true, node: process.version, directory, elapsedMs: Date.now() - begun, renewals: proof.renewals, acknowledgements, observationCount: observations.length, historicalSources: 70, providerRequests, maxPacketGapSeconds: probe.maxGap, maxGopSeconds: probe.maxGop, streams: probe.streams, limits: 'Packaged Node22 real controller/relay HTTP/decoder/renderer/encoder/sender; injected local control and provider DNS/transport plus local RTMP sink. Production HTTPS/SSRF defaults unchanged. No hosted/provider acceptance or new two-hour soak.' };
  await writeFile(`${directory}/samples.json`, JSON.stringify(samples, null, 2));
  await writeFile(`${directory}/observations.json`, JSON.stringify(observations, null, 2));
  await writeFile(`${directory}/result.json`, JSON.stringify(result, null, 2)); console.log(JSON.stringify(result));
} finally {
  clearInterval(watchdog); await worker.stop(); relay.stop(); provider.closeAllConnections(); provider.close(); receiver.kill('SIGKILL'); for (const child of sources) child.kill('SIGKILL');
  await writeFile(`${directory}/samples.json`, JSON.stringify(samples, null, 2));
  await writeFile(`${directory}/acknowledgements.json`, JSON.stringify(acknowledgements, null, 2));
}
