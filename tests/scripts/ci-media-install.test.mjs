import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { selectBackendTests } from '../../.github/scripts/run-backend-tests.cjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { parse } from 'yaml';

test('FFmpeg setup and the broad script suite run in the same separate job', async () => {
 const workflow = parse(await readFile('.github/workflows/baseline-checks.yml', 'utf8'));
 const steps = workflow.jobs['verify-script-contracts'].steps;
 const install = steps.findIndex(step => step.name === 'Install script media test prerequisites');
 const scripts = steps.findIndex(step => step.name === 'Verify affected script contracts');
 const relay = steps.findIndex(step => step.name === 'Verify media relay package');
 assert.ok(install >= 0 && install < relay && relay < scripts);
 assert.match(steps[relay].run, /pnpm --filter @vrdex\/media-relay test/);
 assert.equal(steps[relay].if, undefined);
 assert.equal(steps[install].run, 'bash .github/scripts/install-ffmpeg.sh');
 assert.match(steps[scripts].run, /node scripts\/guard-main-worktree\.mjs\nnode \.github\/scripts\/run-script-contracts\.cjs/);
 const apiSteps = workflow.jobs['verify-api-mcp'].steps;
 assert.ok(apiSteps.every(step => !step.run?.includes('ffmpeg')));
 const verify = apiSteps.find(step => step.name === 'Run MCP package verification');
 assert.equal(verify.run, 'pnpm typecheck:vrdex-mcp && pnpm test:vrdex-mcp && pnpm smoke:mcp-compat && pnpm check:mcp-client-matrix');
});

// Only inspect names and dependency skips. A simulated process can assert on
// FFmpeg errors without invoking a binary or installing the media toolchain.
const mediaTool = /\bff(?:mpeg|probe)\b/i;

function isExpectedMessage(node) {
 const property = node.parent;
 if (!ts.isPropertyAssignment(property) || property.name.getText() !== 'message') return false;
 const call = property.parent.parent;
 return ts.isCallExpression(call) && /^assert\.(?:rejects|throws)$/.test(call.expression.getText());
}

function mediaReference(node) {
 if (ts.isPropertyAssignment(node) && node.name.getText() === 'skip') {
  return mediaTool.test(node.initializer.getText());
 }
 if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'skip') {
  return node.arguments.some(arg => mediaTool.test(arg.getText()));
 }
 if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
  return !isExpectedMessage(node) && /(?:^\s*|[/\\'"`]|[;&|]\s*)ff(?:mpeg|probe)\b/i.test(node.text);
 }
 return ts.forEachChild(node, mediaReference);
}

function needsMediaRunner(source) {
 if (!mediaTool.test(source)) return false;
 const file = ts.createSourceFile('backend.test.ts', source, ts.ScriptTarget.Latest, true);
 return ts.forEachChild(file, mediaReference) === true;
}

test('media selection distinguishes executables and skips from simulated process diagnostics', () => {
 for (const source of [
  'spawnSync("ffmpeg", args)',
  "const executable = '/opt/bin/ffprobe'",
  'const executable = "C:\\\\tools\\\\ffmpeg.exe"',
  'const cmd = `ffprobe -show_format ${input}`',
  'exec("ffmpeg input.mp4")',
  'const command = `ffmpeg ${args}`',
  't.skip("requires FFmpeg")',
  'test("probe", { skip: !available && "FFmpeg unavailable" }, check)',
  'const cmd = "ffprobe media.mp4"; execSync(cmd)',
  'spawnSync("sh", ["-c", "ffprobe input.mp4"])',
  'const tool = `${bin}/ffmpeg`',
 ]) assert.ok(needsMediaRunner(source), source);

 for (const source of [
  'assert.rejects(result, /FFmpeg exited before/)',
  'assert.rejects(result, { message: "ffmpeg exited with 7" })',
  'assert.equal(ffmpeg.progressMs, 1250)',
  'execSync("echo FFmpeg unavailable")',
 ]) assert.equal(needsMediaRunner(source), false, source);
});

test('both backend groups together run each tracked backend test exactly once', async () => {
 const tracked = execFileSync('git', ['ls-files', '-z', '--', 'tests/backend'], { encoding: 'utf8' })
   .split('\0').filter(file => file.endsWith('.test.ts')).sort();
 const media = selectBackendTests('media');
 assert.deepEqual(media, ['output', 'poster', 'renderer'].map(name => `tests/backend/event-broadcast-${name}.test.ts`));
 const unit = selectBackendTests('unit');
 assert.deepEqual([...unit, ...media].sort(), tracked);
 for (const file of unit) {
  assert.equal(needsMediaRunner(await readFile(file, 'utf8')), false, file + ' needs the backend media runner');
 }
 assert.throws(() => selectBackendTests('unknown'), /Expected unit or media/);
});

test('backend media coverage is required even when broad scripts are waived', async () => {
 const { jobs } = parse(await readFile('.github/workflows/baseline-checks.yml', 'utf8'));
 const backend = jobs['typecheck-backend'];
 const media = jobs['verify-script-contracts'];
 assert.equal(backend.if, undefined);
 assert.ok(backend.steps.every(step => !step.run?.includes('ffmpeg')));
 assert.equal(media.if, "${{ !cancelled() }}");
 for (const [job, group] of [[backend, 'unit'], [media, 'media']]) {
  const step = job.steps.find(step => step.name === `Run backend ${group} tests`);
  assert.equal(step.if, undefined);
  assert.equal(step.run.trim(), `node scripts/guard-main-worktree.mjs\nnode .github/scripts/run-backend-tests.cjs ${group}`);
 }
 const stepIndex = name => media.steps.findIndex(step => step.name === name);
 assert.equal(media.steps[stepIndex('Run backend media tests')]['timeout-minutes'], 3);
 assert.ok(stepIndex('Install script media test prerequisites') < stepIndex('Run backend media tests'));
 assert.ok(stepIndex('Run backend media tests') < stepIndex('Verify affected script contracts'));
});

test('media CI configures HTTPS mirrors without weakening package verification', async () => {
 const workflow = parse(await readFile('.github/workflows/baseline-checks.yml', 'utf8'));
 workflow.jobs.reusableProbe = { uses: './.github/workflows/reusable.yml' };
 const installs = Object.values(workflow.jobs).flatMap(job => job.steps ?? []).filter(step => ['Install script media test prerequisites', 'Install backend media test prerequisites', 'Install FFmpeg'].includes(step.name));
 assert.equal(installs.length, 2);
 for (const step of installs) {
  const restreamInstall = step.name === 'Install FFmpeg';
  assert.equal(step['timeout-minutes'], restreamInstall ? 8 : 6);
  assert.equal(step.run, 'bash .github/scripts/install-ffmpeg.sh');
  assert.equal(step.if, restreamInstall ? "steps.changes.outputs.enabled == 'true'" : undefined);
 }
 for (const file of ['install-ffmpeg.sh', 'configure-ubuntu-mirror.mjs']) {
  assert.doesNotMatch(await readFile('.github/scripts/' + file, 'utf8'), /allow-unauthenticated|AllowInsecureRepositories|Check-Valid-Until=false|trusted=yes/);
 }
});

async function runSetup(scenario) {
  const script = (await readFile('.github/scripts/install-ffmpeg.sh', 'utf8')).replaceAll('\r\n', '\n');
  // The outer sudo and the apt-get inside the timed download are both stubs.
  const input = `
scenario=${scenario}
installed=false
ffmpeg() { echo ffmpeg; [[ "$scenario" == warm || "$scenario" == probe || "$installed" == true ]]; }
ffprobe() { echo ffprobe; [[ "$scenario" == warm || "$installed" == true ]]; }
apt-get() {
  echo "apt-get $*"
  if [[ "$scenario" == index && "$*" == *update* ]]; then return 100; fi
  if [[ "$scenario" == download && "$*" == *--download-only* ]]; then return 100; fi
}
export scenario
export -f apt-get
sudo() {
  case "$1" in
    timeout)
      echo "timeout $4"
      if [[ "$4" == 60s && "$scenario" == fallback ]]; then return 124; fi
      if [[ "$scenario" == failed ]]; then return 124; fi
      shift 4
      "$@"
      ;;
    apt-get) echo "install $*"; installed=true ;;
    *) echo "$*" ;;
  esac
}
${script}`;
  const result = spawnSync('bash', ['-s'], { input, encoding: 'utf8' });
  assert.ifError(result.error);
  const status = { failed: 124, index: 100, download: 100 }[scenario] ?? 0;
  assert.equal(result.status, status, result.stdout + result.stderr);
  return result.stdout;
}

test('FFmpeg checks both binaries before using the bounded MIT and Ubuntu downloads', async () => {
  assert.equal(await runSetup('warm'), '');
  for (const scenario of ['probe', 'cold', 'fallback']) {
    const log = await runSetup(scenario);
    assert.match(log, /configure-ubuntu-mirror\.mjs\ntimeout 60s\n/);
    assert.match(log, /install --download-only --no-install-recommends --yes ffmpeg/);
    assert.match(log, /install apt-get install --no-download --no-install-recommends --yes ffmpeg\nffmpeg\nffprobe/);
    assert.ok(log.includes(' update'));
    assert.equal(log.includes('timeout 190s'), scenario === 'fallback');
    assert.equal(log.includes('--fallback'), scenario === 'fallback');
  }
});

test('a failed Ubuntu retry cannot reach installation', async () => {
  const log = await runSetup('failed');
  assert.match(log, /timeout 60s[\s\S]*--fallback\ntimeout 190s/);
  assert.doesNotMatch(log, /--no-download/);
});

test('package errors identify the failed phase and stop before installation', async () => {
  const index = await runSetup('index');
  assert.match(index, /package index refresh failed \(exit 100\)/);
  assert.doesNotMatch(index, /--download-only|--no-download/);
  const download = await runSetup('download');
  assert.match(download, /package download failed \(exit 100\)/);
  assert.doesNotMatch(download, /--no-download/);
});
