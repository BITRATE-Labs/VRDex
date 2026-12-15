import test from 'node:test';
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
 const mediaSetup = steps[install];
 assert.match(mediaSetup.run, /apt-get install --download-only --no-install-recommends --yes ffmpeg/);
 assert.match(mediaSetup.run, /sudo apt-get install --no-download --no-install-recommends --yes ffmpeg\nffmpeg -version\nffprobe -version/);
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
  if (restreamInstall) {
   assert.ok(step.run.startsWith('if command -v ffmpeg && command -v ffprobe; then exit 0; fi'));
   assert.match(step.run, /apt-get install --no-download --no-install-recommends --yes ffmpeg/);
  }
  assert.match(step.run, /sudo timeout -k 5s "\$1" bash -ec/);
  const attempts = step.run.match(/if ! fetch_ffmpeg (\d+)s; then[\s\S]*https:\/\/security\.ubuntu\.com\/ubuntu\/[\s\S]*\n\s+fetch_ffmpeg (\d+)s\nfi/);
  assert.ok(attempts);
  const [primary, retry] = attempts.slice(1).map(Number);
  assert.equal(primary, 60);
  assert.equal(primary + retry, restreamInstall || scriptInstall ? 250 : 210);
  const mirror = step.run.indexOf('sudo "$(command -v node)" .github/scripts/configure-ubuntu-mirror.mjs');
  assert.ok(mirror >= 0 && mirror < step.run.search(/apt-get[^\n]* update/));
  assert.doesNotMatch(step.run, /allow-unauthenticated|AllowInsecureRepositories|Check-Valid-Until=false|trusted=yes/);
  assert.doesNotMatch(await readFile('.github/scripts/configure-ubuntu-mirror.mjs', 'utf8'), /allow-unauthenticated|AllowInsecureRepositories|Check-Valid-Until=false|trusted=yes/);
 }
});
