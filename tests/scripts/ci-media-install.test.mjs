import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';

test('API and MCP verification installs FFmpeg before full script coverage', async () => {
 const workflow = parse(await readFile('.github/workflows/baseline-checks.yml', 'utf8'));
 const steps = workflow.jobs['verify-api-mcp'].steps;
 const install = steps.findIndex(step => step.name === 'Install script media test prerequisites');
 const verify = steps.findIndex(step => step.name === 'Run MCP package verification');
 assert.ok(install >= 0 && install < verify, 'FFmpeg must be installed before MCP verification');
 const mediaSetup = steps[install];
 assert.equal(mediaSetup['timeout-minutes'], 6);
 assert.match(mediaSetup.run, /sudo "\$\(command -v node\)" \.github\/scripts\/configure-ubuntu-mirror\.mjs/);
 assert.match(mediaSetup.run, /sudo timeout -k 5s 125s bash -ec/);
 assert.match(mediaSetup.run, /apt-get[^\n]* update/);
 assert.match(mediaSetup.run, /apt-get install --download-only --no-install-recommends --yes ffmpeg/);
 assert.match(mediaSetup.run, /if ! fetch_ffmpeg; then[\s\S]*https:\/\/security\.ubuntu\.com\/ubuntu\/[\s\S]*\n\s+fetch_ffmpeg\nfi/);
 assert.match(mediaSetup.run, /sudo apt-get install --no-download --no-install-recommends --yes ffmpeg\nffmpeg -version/);
 assert.equal(steps[verify].run, 'pnpm typecheck:vrdex-mcp && pnpm test:vrdex-mcp && pnpm smoke:mcp-compat && pnpm check:mcp-client-matrix');
 const scripts = steps.findIndex(step => step.name === 'Verify affected script contracts');
 assert.ok(scripts > verify);
 assert.equal(steps[scripts].run, 'pnpm test:scripts');
 assert.equal(steps[scripts].if, "env.RUN_BROAD_SCRIPTS == 'true'");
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
  assert.match(step.run, /sudo timeout -k 5s (?:105|125)s bash -ec/);
  assert.match(step.run, /if ! fetch_ffmpeg; then[\s\S]*https:\/\/security\.ubuntu\.com\/ubuntu\/[\s\S]*\n\s+fetch_ffmpeg\nfi/);
  const mirror = step.run.indexOf('sudo "$(command -v node)" .github/scripts/configure-ubuntu-mirror.mjs');
  assert.ok(mirror >= 0 && mirror < step.run.search(/apt-get[^\n]* update/));
  assert.doesNotMatch(step.run, /allow-unauthenticated|AllowInsecureRepositories|Check-Valid-Until=false|trusted=yes/);
  assert.doesNotMatch(await readFile('.github/scripts/configure-ubuntu-mirror.mjs', 'utf8'), /allow-unauthenticated|AllowInsecureRepositories|Check-Valid-Until=false|trusted=yes/);
 }
});
