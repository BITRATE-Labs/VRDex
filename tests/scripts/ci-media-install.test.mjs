import test from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
test('media CI configures HTTPS mirrors without weakening package verification', async () => {
 const workflow = parse(await readFile('.github/workflows/baseline-checks.yml', 'utf8'));
 workflow.jobs.reusableProbe = { uses: './.github/workflows/reusable.yml' };
 const installs = Object.values(workflow.jobs).flatMap(job => job.steps ?? []).filter(step => ['Install script media test prerequisites', 'Install backend media test prerequisites', 'Install FFmpeg'].includes(step.name));
 assert.equal(installs.length, 3);
 for (const step of installs) {
  const restreamInstall = step.name === 'Install FFmpeg';
  const scriptInstall = step.name === 'Install script media test prerequisites';
  assert.equal(step['timeout-minutes'], restreamInstall ? 8 : scriptInstall ? 6 : 5);
  assert.equal(step.run, 'bash .github/scripts/install-ffmpeg.sh');
  if (restreamInstall) assert.equal(step.if, "steps.changes.outputs.enabled == 'true'");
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
apt-get() { echo "apt-get $*"; }
export -f apt-get
sudo() {
  case "$1" in
    timeout)
      echo "timeout $4"
      if [[ "$4" == 35s && "$scenario" != cached && "$scenario" != probe ]]; then return 124; fi
      if [[ "$4" == 55s && "$scenario" != refreshed ]]; then return 124; fi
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
  assert.equal(result.status, scenario === 'failed' ? 124 : 0, result.stdout + result.stderr);
  return result.stdout;
}

test('FFmpeg skips only when both binaries work and tries local indexes before a refresh', async () => {
  assert.equal(await runSetup('warm'), '');
  for (const scenario of ['cached', 'probe', 'refreshed', 'fallback']) {
    const log = await runSetup(scenario);
    assert.match(log, /^timeout 35s/);
    assert.match(log, /install --download-only --no-install-recommends --yes ffmpeg/);
    assert.match(log, /install apt-get install --no-download --no-install-recommends --yes ffmpeg\nffmpeg\nffprobe/);
    assert.equal(log.includes('configure-ubuntu-mirror.mjs'), ['refreshed', 'fallback'].includes(scenario));
    assert.equal(log.includes(' update'), ['refreshed', 'fallback'].includes(scenario));
    assert.equal(log.includes('--fallback'), scenario === 'fallback');
  }
});

test('a failed Ubuntu retry cannot reach installation', async () => {
  const log = await runSetup('failed');
  assert.match(log, /timeout 55s[\s\S]*--fallback\ntimeout 165s/);
  assert.doesNotMatch(log, /--no-download/);
});
