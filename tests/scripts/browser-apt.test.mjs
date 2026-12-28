import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parse } from 'yaml';

const helper = '.github/scripts/install-browser-deps.sh';

const functional = new Set(['playwright-data-flow', 'hosted-data-flow', 'production-smoke', 'hosted-mcp-smoke']);

function assertDeploymentFallback(file, native) {
  if (['vercel-preview-deploy.yml', 'staging-deploy.yml'].includes(file)) {
    assert.ok(native.run.includes(`if [[ -f ${helper} ]]; then`), file);
    assert.match(native.run, /configure-ubuntu-mirror\.mjs --browser\n/, file);
    assert.ok(native.run.includes('pnpm --dir apps/web exec playwright install-deps chromium'), file);
  }
}

function checkBrowserInstallSteps(id, job, file, profiles) {
  for (const [index, step] of (job.steps ?? []).entries()) {
    if (!step.run?.includes('playwright install ')) continue;
    const probe = functional.has(id) && step.run.endsWith(' chromium');
    const native = job.steps[probe ? index + 1 : index - 1];
    const setup = native.run?.split('\n').find(line => line.trim().startsWith(`bash ${helper} `));
    const profile = setup?.trim().split(' ').at(-1);
    assert.equal(profile === 'functional', probe, id);
    profiles.push(profile);
    assert.equal(setup?.trim(), `bash ${helper} ${profile}`);
    assertDeploymentFallback(file, native);
    assert.equal(native.if, step.if, file);
    assert.equal(native['timeout-minutes'], profile === 'firefox' ? 9 : 6);
    assert.equal(step['timeout-minutes'], 4);
    assert.equal(step['working-directory'], 'apps/web');
    const target = probe ? '--only-shell chromium' : profile === 'firefox' ? 'firefox' : 'chromium';
    assert.equal(step.run, `pnpm exec playwright install ${target}`);
  }
}

test('only functional checks can launch Chromium before preparing system packages', async () => {
  const profiles = [];
  for (const file of ['baseline-checks.yml', 'deployed-health.yml', 'staging-deploy.yml', 'vercel-preview-deploy.yml']) {
    const workflow = parse(await readFile(`.github/workflows/${file}`, 'utf8'), { uniqueKeys: true });
    for (const [id, job] of Object.entries(workflow.jobs)) {
      checkBrowserInstallSteps(id, job, file, profiles);
    }
  }
  assert.deepEqual(profiles.sort(), ['broadcast', ...Array(7).fill('chromium'), 'firefox', ...Array(4).fill('functional')]);
  const mirror = await readFile('.github/scripts/configure-ubuntu-mirror.mjs', 'utf8');
  assert.match(mirror, /priority:1/);
  assert.doesNotMatch(mirror + await readFile(helper, 'utf8'), /allow-unauthenticated|AllowInsecureRepositories|Check-Valid-Until=false|trusted=yes/);
});

async function runInstall(scenario, profile = 'chromium') {
  const script = (await readFile(helper, 'utf8')).replaceAll('\r\n', '\n');
  // No system packages or mirrors change in these tests.
  const input = `
scenario=${scenario}
installed=false
media_attempts=0
node() { return 1; }
pnpm() {
  if [[ "$*" == "--dir apps/web exec node "* ]]; then
    echo probe
    [[ "$scenario" == launch || ( "$scenario" == cold && "$installed" == true ) ]]
    return
  fi
  if [[ "$*" != *--dry-run* ]]; then
    echo "ordinary $*"
    [[ "$scenario" != blocked ]]
    return
  fi
  if [[ "$scenario" == noisy || "$scenario" == conflict ]]; then
    echo "pnpm warning" >&2
    echo "All system dependencies are installed."
    if [[ "$scenario" == conflict ]]; then echo "Missing system dependencies (1):"; fi
    return 0
  fi
  if [[ "$scenario" == print ]]; then echo "would install apt packages"; return 0; fi
  if [[ "$scenario" == warm || "$installed" == true ]]; then echo "All system dependencies are installed."; return 0; fi
  if [[ "$scenario" == truncated ]]; then echo "Missing system dependencies (2):"; echo "  libegl1"; return 1; fi
  if [[ "$scenario" == unknown ]]; then echo "unexpected format"; return 1; fi
  echo 'Missing system dependencies (2):'
  echo '  fonts-noto-color-emoji'
  echo '  libasound2t64'
  return 1
}
sudo() {
  echo "sudo $*"
  case " $* " in
    *" update "*)
      if ((media_attempts)); then
        case "$scenario" in
          media_late) SECONDS=450 ;;
          media_expired) SECONDS=480 ;;
        esac
      fi
      [[ "$scenario" != stale ]] ;;
    *" --download-only ffmpeg pulseaudio pulseaudio-utils "*)
      media_attempts=$((media_attempts + 1))
      [[ "$scenario" != media_failed && ( ! "$scenario" =~ ^(media_stall|both_stall|media_late|media_expired)$ || "$media_attempts" == 2 ) ]] ;;
    *" --download-only "*) [[ "$scenario" != stalled && "$scenario" != blocked && "$scenario" != both_stall ]] ;;
    *" --no-download "*) installed=true ;;
  esac
}
${script}`;
  const result = spawnSync('bash', ['-s', '--', profile], { input, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, ['blocked', 'broken', 'media_failed', 'media_expired'].includes(scenario) ? 1 : 0, result.stdout + result.stderr);
  return result.stdout + result.stderr;
}

test('functional Chromium requires a successful launch, even after repairing dependencies', async () => {
  const ready = await runInstall('launch', 'functional');
  assert.match(ready, /^probe$/m);
  assert.doesNotMatch(ready, /sudo|ordinary/);
  for (const scenario of ['cold', 'broken']) {
    const output = await runInstall(scenario, 'functional');
    assert.match(output, /^probe\n[\s\S]*--no-download[\s\S]*\nprobe\n/);
    assert.equal(output.includes('::error::Chromium still cannot launch'), scenario === 'broken');
  }
  assert.match(await runInstall('blocked', 'functional'), /ordinary --dir apps\/web exec playwright install-deps chromium/);
});

test('a ready Chromium runner needs no privileged setup', async () => {
  assert.equal((await runInstall('warm')).trim(), 'All system dependencies are installed.');
  const noisy = await runInstall('noisy');
  assert.match(noisy, /pnpm warning/);
  assert.doesNotMatch(noisy, /sudo|ordinary/);
  assert.match(await runInstall('conflict'), /ordinary --dir apps\/web exec playwright install-deps/);
});

test('downloads the reported packages before installing and retains the media tools', async () => {
  for (const [profile, extra] of [['chromium', ''], ['broadcast', 'ffmpeg '], ['firefox', '']]) {
    const output = await runInstall('cold', profile);
    assert.match(output, /configure-ubuntu-mirror\.mjs --browser\n/);
    const packages = extra + 'fonts-noto-color-emoji libasound2t64';
    assert.ok(output.includes('--download-only ' + packages));
    assert.ok(output.includes('--no-download ' + packages));
    assert.doesNotMatch(output, /ordinary|--fallback/);
    if (profile === 'firefox') assert.match(output, /apt-get install --yes --no-download ffmpeg pulseaudio pulseaudio-utils/);
  }
});

test('stalled transfers and unknown package lists fall back to Playwright, which must succeed', async () => {
  for (const scenario of ['stale', 'stalled', 'unknown', 'truncated', 'blocked']) {
    const output = await runInstall(scenario, 'broadcast');
    assert.match(output, /configure-ubuntu-mirror\.mjs --browser\n[\s\S]*configure-ubuntu-mirror\.mjs --browser --fallback/);
    if (scenario === 'unknown') assert.match(output, /Unexpected Playwright dependency report: unexpected format/);
    assert.match(output, /ordinary --dir apps\/web exec playwright install-deps chromium/);
    assert.doesNotMatch(output, /--no-download/);
    if (scenario !== 'blocked') assert.match(output, /--yes ffmpeg/);
  }
});

test('a print-only dry run never grants a dependency skip', async () => {
  for (const profile of ['chromium', 'broadcast', 'firefox']) {
    const output = await runInstall('print', profile);
    assert.doesNotMatch(output, /--fallback/);
    assert.match(output, /Unexpected Playwright dependency report: would install apt packages/);
    assert.match(output, /ordinary --dir apps\/web exec playwright install-deps/);
    if (profile === 'firefox') assert.match(output, /apt-get install --yes --no-download ffmpeg pulseaudio pulseaudio-utils/);
  }
});

test('the Firefox audio packages retry a failed transfer before installing offline', async () => {
  for (const scenario of ['media_stall', 'media_failed', 'both_stall', 'media_late']) {
    const output = await runInstall(scenario, 'firefox');
    const download = /timeout -k 5s (\d+)s apt-get install --yes --download-only ffmpeg pulseaudio pulseaudio-utils/g;
    const attempts = [...output.matchAll(download)];
    assert.equal(attempts.length, 2, output);
    assert.equal(Number(attempts[0][1]), 75);
    const retryLimit = Number(attempts[1][1]);
    if (scenario === 'media_late') assert.ok(retryLimit > 0 && retryLimit <= 30, output);
    else assert.ok(retryLimit > 75 && retryLimit <= 480, output);
    const retry = output.slice(attempts[0].index, attempts[1].index);
    if (scenario === 'both_stall') {
      assert.match(output.slice(0, attempts[0].index), /--browser --fallback\n[\s\S]*ordinary .* install-deps firefox/);
      assert.match(retry, /--browser\n[\s\S]* update/);
      assert.doesNotMatch(retry, /--fallback/);
    } else {
      assert.match(retry, /--browser --fallback[\s\S]* update/);
    }
    const install = output.indexOf('apt-get install --yes --no-download ffmpeg pulseaudio pulseaudio-utils');
    if (scenario === 'media_failed') assert.equal(install, -1);
    else assert.ok(install > attempts[1].index);
  }
});

test('an exhausted Firefox download budget never starts an unlimited retry', async () => {
  const output = await runInstall('media_expired', 'firefox');
  assert.match(output, /Firefox package download budget exhausted/);
  assert.equal((output.match(/--download-only ffmpeg pulseaudio pulseaudio-utils/g) ?? []).length, 1);
  assert.doesNotMatch(output, /--no-download ffmpeg pulseaudio pulseaudio-utils/);
});
