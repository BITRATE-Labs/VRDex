import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, access } from 'node:fs/promises';
import test from 'node:test';

const read = path => readFile(new URL('../../' + path, import.meta.url), 'utf8');
const native = 'tests/native/event-media-timing.test.mjs';
const timingSources = new Map([
  ['tests/native/event-media-buffer.mjs', 'cd018f481faba05c78ab55774272614934393c7a25b58b173c8859136cc93e40'],
  ['tests/native/event-media-decoder.mjs', '8052112357de2c0f3eca0684071e0592c27f19013445e86acc04ecafee6aa6e5'],
  ['tests/native/event-media-markers.mjs', 'f36a3a09a68bc69ed68ddb6286cb09a21b2b291f536441b9b7768e87b8e12fc1'],
  ['tests/native/event-media-timing-fixtures.mjs', 'e21cdee0ffc17679410ea7c46fc1dd3772547c712a620a229c82275e30649b8b'],
  ['tests/native/event-media-timing.test.mjs', '577aabbfd9f7855438c2291b53a6ccfe4afe30fa9017dcb79f7b1db9dad2d77d'],
]);
const host = 'tests/scripts/event-media-timing.test.mjs';

test('all 46 timing cases retain the pinned source and full host test command', async () => {
  assert.equal(await access(new URL('../../' + native, import.meta.url)).then(() => true, () => false), true, 'native suite must exist');
  assert.equal(await access(new URL('../../' + host, import.meta.url)).then(() => true, () => false), false);
  for (const [path, expected] of timingSources) {
    const source = (await read(path)).replace(/\r\n/g, '\n');
    assert.equal(createHash('sha256').update(source).digest('hex'), expected, path);
  }
  const pkg = JSON.parse(await read('package.json'));
  assert.equal(pkg.scripts['test:scripts'], 'node --import tsx --test tests/scripts/**/*.test.ts tests/scripts/*.test.mjs');
  assert.equal(pkg.scripts['verify:vrdex-mcp'], 'pnpm typecheck:vrdex-mcp && pnpm test:vrdex-mcp && pnpm test:scripts && pnpm smoke:mcp-compat && pnpm check:mcp-client-matrix');
});

test('the owner keeps all four files, 90 outcomes and its original serialization and timeouts', async () => {
  const owner = await read('workers/restream/tests/owner_proof.mjs');
  const files = [...owner.matchAll(/"(tests\/[^\"]+)"/g)].map(match => match[1]);
  assert.deepEqual(files, ['tests/backend/event-twitch-input.test.ts', 'tests/backend/event-broadcast-renderer.test.ts', native, 'tests/scripts/event-capacity-output-contracts.test.mjs']);
  const { selectCoverage } = await import('./ci-scopes.cjs');
  const prCoverage = file => selectCoverage({ eventName: "pull_request", files: [file], labels: [] });
  assert.equal(prCoverage(".github/workflows/baseline-checks.yml").restreamWaivable, true);
  for (const file of new Set([...files, ...timingSources.keys()])) {
    const coverage = prCoverage(file);
    assert.equal(coverage.restream, true, file);
    assert.equal(coverage.restreamWaivable, false, file);
  }
  assert.match(owner, /timeout: 90000/); assert.match(owner, /concurrency: 1/);
  assert.match(owner, /outcomes.length === 90/); assert.match(owner, /--experimental-strip-types/);
  const gate = await read('scripts/event-twitch-input-proof.mjs');
  assert.match(gate, /timeoutMs: 240000/); assert.match(gate, /timeoutMs: 120000/);
  assert.match(gate, /request.case === "all" \? 42/);
  const manifest = JSON.parse(await read('workers/restream/packaging-manifest.json'));
  assert.equal(manifest.includes(host), false);
  const imageWorkflow = await read('.github/workflows/restream-image.yml');
  for (const file of new Set([...files, ...timingSources.keys()])) {
    assert.equal(manifest.filter(path => path === file).length, 1, file);
    assert.ok(imageWorkflow.includes("'" + file + "'"), file);
  }
});

test('selected restream changes retain the full native gate and required job dependency', async () => {
  const workflow = (await read('.github/workflows/baseline-checks.yml')).replace(/\r\n/g, '\n');
  const selection = workflow.split('  visual-selection:\n')[1].split('\n  ci-selector:')[0];
  assert.match(selection, /name: Test selection and verification contracts\s+run: node --test [^\n]*\.github\/scripts\/restream-native\*\.test\.mjs/);
  const job = workflow.split('  restream-local-checks:\n')[1].split('\n  build-web:')[0];
  assert.match(job, /timeout-minutes: 20/);
  const steps = job.split('      - name: ').slice(1);
  const named = name => steps.find(step => step.startsWith(name + '\n'));
  for (const name of ['Setup pnpm', 'Setup Node.js', 'Build hosted restream worker image', 'Run required native transport gate', 'Verify captured transport with packaged runtime']) {
    const step = named(name); assert.ok(step, name);
    assert.doesNotMatch(step, /continue-on-error/);
  }
  const gate = named('Run required native transport gate');
  assert.match(gate, /timeout-minutes: 8/);
  assert.match(gate, /node \.github\/scripts\/restream-native.mjs/);
  assert.equal(steps.indexOf(gate), steps.indexOf(named('Build hosted restream worker image')) + 1);
  const captured = named('Verify captured transport with packaged runtime');
  assert.equal(steps.indexOf(captured), steps.indexOf(gate) + 1);
  assert.match(captured, /timeout-minutes: 5/);
  assert.match(captured, /--network none --read-only --cap-drop ALL/);
  assert.match(captured, /tests:\/tests:ro/);
  assert.match(captured, /CAPTURED_TRANSPORT_NATIVE=1/);
  assert.match(captured, /CAPTURED_TRANSPORT_RUNTIME_ROOT=\/app/);
  assert.match(captured, /vrdex-restream-worker:ci node --test \/tests\/scripts\/event-captured-transport.test.mjs/);
  assert.doesNotMatch(captured, /(?:-v|--volume|--mount)[^\n]*:\/app(?:[:\s]|$)/);
  assert.match(named('Build hosted restream worker image'), /docker build -f workers\/restream\/Dockerfile -t vrdex-restream-worker:ci \./);
  assert.match(workflow.split('  build-web:')[1].split('    steps:')[0], /- restream-local-checks/);
  assert.match(workflow, /run: pnpm typecheck:vrdex-mcp && pnpm test:vrdex-mcp && pnpm smoke:mcp-compat && pnpm check:mcp-client-matrix/);
  assert.match(workflow.split('  verify-script-contracts:')[1].split('  typecheck-web:')[0], /name: Verify affected script contracts\s+id: broad-contracts\s+if: env.RUN_BROAD_SCRIPTS == 'true'[\s\S]*?node \.github\/scripts\/run-script-contracts\.cjs/);
  for (const name of ['Build hosted restream worker image', 'Run required native transport gate', 'Verify captured transport with packaged runtime']) assert.match(named(name), /if: steps.changes.outputs.enabled == 'true'/);
});

test('name manifest is independent F1 evidence with 132 unique identities and the original wall-rate contract', async () => {
  const names = JSON.parse(await read('.github/scripts/restream-native-names.json'));
  assert.equal(names.sourceRevision, 'f1c49529af964696d82aaf4c9e3bb5d90b69053e');
  assert.equal(names.sourceReceiptSha256, 'cd2827502ef78e9667a7e93e1513e696b3d9f475300633980397e010eb671bd0');
  assert.equal(names.python.length, 42); assert.equal(new Set(names.python).size, 42);
  assert.equal(names.node.length, 90); assert.equal(new Set(names.node).size, 90);
  assert.equal(names.node.filter(name => name === 'real buffered decoder advances source media at wall rate without a test pacing override').length, 1);
});
