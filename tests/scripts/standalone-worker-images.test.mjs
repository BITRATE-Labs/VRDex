import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';

const read = path => readFileSync(path, 'utf8').replaceAll('\r', '');
const workflow = parse(read('.github/workflows/standalone-worker-images.yml'));
const { steps, strategy } = workflow.jobs.publish;
const target = steps.find(step => step.id === 'target');
const publish = steps.find(step => step.id === 'publish');
const sha = 'a'.repeat(40);
const digest = 'sha256:' + 'f'.repeat(64);
const account = '1'.repeat(12);
const registry = account + '.dkr.ecr.us-east-1.amazonaws.com';

test('manual jobs use the reviewed main commit and one repository per ECR session', () => {
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.equal(workflow.jobs.publish.if, "github.repository == 'BITRATE-Labs/VRDex' && github.ref == 'refs/heads/main'");
  assert.deepEqual(strategy.matrix.include, [
    { repository: 'vrdex-discord-gateway', directory: 'apps/discord-gateway', role: 'AWS_DISCORD_GATEWAY_RELEASE_ROLE_ARN' },
    { repository: 'vrdex-group-telemetry', directory: 'workers/group-telemetry', role: 'AWS_GROUP_TELEMETRY_RELEASE_ROLE_ARN' },
  ]);
  assert.deepEqual(workflow.jobs.publish.env, {
    REPOSITORY: '${{ matrix.repository }}', RELEASE_ROLE: '${{ vars[matrix.role] }}', IMAGE_TAG: 'standalone-${{ github.sha }}',
  });
  assert.equal(target.env.INFRA_ROLE, '${{ vars.AWS_TERRAFORM_ROLE_ARN }}');
  assert.equal(target.env.REQUESTED_SHA, '${{ inputs.source_sha }}');
  assert.equal(publish.env.DIRECTORY, '${{ matrix.directory }}');
  assert.equal(publish.env.REGISTRY, '${{ steps.target.outputs.account }}.dkr.ecr.us-east-1.amazonaws.com');
  const credentials = steps.find(step => step.uses?.startsWith('aws-actions/configure-aws-credentials@'));
  assert.ok(steps.indexOf(target) < steps.indexOf(credentials) && steps.indexOf(credentials) < steps.indexOf(publish));
  const comparison = steps.find(step => step.run?.includes('unittest discover -s tests/scripts -p test_worker_sources.py'));
  assert.ok(comparison && steps.indexOf(comparison) < steps.indexOf(credentials));
  const session = credentials.with;
  assert.equal(session['allowed-account-ids'], '${{ steps.target.outputs.account }}');
  assert.equal(session['role-to-assume'], '${{ env.RELEASE_ROLE }}');
  const { Statement } = JSON.parse(session['inline-session-policy']);
  assert.equal(Statement.length, 2);
  assert.deepEqual(Statement[0], { Effect: 'Allow', Action: 'ecr:GetAuthorizationToken', Resource: '*' });
  assert.equal(Statement[1].Resource, 'arn:aws:ecr:us-east-1:${{ steps.target.outputs.account }}:repository/${{ matrix.repository }}');
  assert.equal(Statement[1].Effect, 'Allow');
  assert.deepEqual(Statement[1].Action.toSorted(), [
    'ecr:DescribeRepositories', 'ecr:BatchGetImage', 'ecr:GetDownloadUrlForLayer',
    'ecr:BatchCheckLayerAvailability', 'ecr:InitiateLayerUpload', 'ecr:UploadLayerPart',
    'ecr:CompleteLayerUpload', 'ecr:PutImage',
  ].sort());
});

test('startup checks agree with the configuration errors in the two workers', () => {
  const gateway = read('apps/discord-gateway/src/index.ts');
  const collector = read('workers/group-telemetry/worker.mjs');
  const tokenError = 'DISCORD_BOT_TOKEN is required to start the VRDex Discord Gateway service.';
  assert.ok(gateway.includes(tokenError) && publish.run.includes('Error: ' + tokenError));
  assert.ok(collector.includes('requiredEnv("VRDEX_GROUP_TELEMETRY_ENABLED")'));
  assert.ok(collector.includes('${name} is required.'));
  assert.ok(publish.run.includes('Error: VRDEX_GROUP_TELEMETRY_ENABLED is required.'));
});

// Execute the actual shell steps with no cloud credentials or Docker connection.
const doubles = String.raw`
export RUNNER_TEMP="$PWD" DOCKER_CONFIG="$PWD/docker" GITHUB_STEP_SUMMARY=summary GITHUB_OUTPUT=outputs
git() { test "$*" = "rev-parse HEAD" && echo "$CHECKOUT"; }
timeout() { shift; "$@"; }
python3() {
  [[ "$1" == -B && "$2" == scripts/verify_worker_sources.py && "$3" == "$DIRECTORY" ]] || return 8
  echo "compare $4" >> commands
  [[ "$CASE" != source && "$CASE" != stale ]]
}
aws() {
  test "$1" = ecr || return 9
  case "$2" in
    describe-repositories)
      if [[ "$CASE" == mutable ]]; then echo MUTABLE; else echo IMMUTABLE; fi ;;
    get-login-password) echo fixture ;;
    batch-get-image)
      [[ "$3" == --repository-name && "$4" == "$REPOSITORY" ]] || return 9
      [[ "$5" == --image-ids && "$6" == "imageTag=standalone-$GITHUB_SHA" ]] || return 9
      if [[ "$CASE" == existing || "$CASE" == stale || -e pushed ]]; then echo "$DIGEST None"
      elif [[ "$CASE" == unexpected ]]; then echo 'None InvalidImageTag'
      else echo 'None ImageNotFound'; fi ;;
    *) return 9 ;;
  esac
}
docker() {
  echo "$*" >> commands
  case "$1" in
    login) read -r value; test "$value" = fixture ;;
    push) touch pushed ;;
    image)
      if [[ "$CASE" == platform ]]; then echo "linux/arm64 node $GITHUB_SHA"
      elif [[ "$CASE" == revision ]]; then echo 'linux/amd64 node wrong'
      else echo "linux/amd64 node $GITHUB_SHA"; fi ;;
    run)
      [[ "$*" == *"--network none"* && "$*" == *"--read-only"* ]] || return 4
      if [[ "$*" == *"--test "* ]]; then
        [[ "$CASE" != test ]] || return 6
        [[ "$CASE" != after-push || ! -e pushed ]] || return 7
        return 0
      fi
      if [[ "$CASE" == entry ]]; then echo 'Error: module not found'
      elif [[ "$REPOSITORY" == vrdex-discord-gateway ]]; then
        echo 'Error: DISCORD_BOT_TOKEN is required to start the VRDex Discord Gateway service.'
      else echo 'Error: VRDEX_GROUP_TELEMETRY_ENABLED is required.'; fi
      return 1 ;;
    build|tag|pull|logout) : ;;
    *) return 8 ;;
  esac
}
`;

function exercise(t, worker, scenario) {
  const dir = mkdtempSync(join(tmpdir(), 'worker-image-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { repository, directory } = worker;
  const bash = process.platform === 'win32' ? join(process.env.ProgramFiles, 'Git/bin/bash.exe') : 'bash';
  const result = spawnSync(bash, ['--noprofile', '--norc'], {
    cwd: dir, encoding: 'utf8', timeout: 15000,
    input: [doubles, target.run, publish.run].join('\n'),
    env: {
      PATH: '/usr/bin:/bin', SystemRoot: process.env.SystemRoot, CASE: scenario,
      INFRA_ROLE: 'arn:aws:iam::' + account + ':role/infrastructure',
      RELEASE_ROLE: 'arn:aws:iam::' + (scenario === 'role' ? '2'.repeat(12) : account) + ':role/' + repository + '-release',
      CHECKOUT: scenario === 'checkout' ? 'b'.repeat(40) : sha,
      REQUESTED_SHA: scenario === 'sha' ? 'c'.repeat(40) : sha,
      GITHUB_SHA: sha, REPOSITORY: repository, DIRECTORY: directory,
      IMAGE_TAG: (scenario === 'managed-tag' ? 'git-' : 'standalone-') + sha, REGISTRY: registry, DIGEST: scenario === 'digest' ? 'invalid' : digest,
    },
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  const contents = name => existsSync(join(dir, name)) ? read(join(dir, name)) : '';
  return { status: result.status, error: result.stderr, commands: contents('commands'), summary: contents('summary'), account: contents('outputs') };
}

for (const worker of strategy.matrix.include) {
  for (const scenario of ['new', 'existing', 'source', 'stale', 'role', 'checkout', 'sha', 'managed-tag', 'mutable', 'unexpected', 'platform', 'revision', 'test', 'entry', 'digest', 'after-push']) {
    test(worker.repository + ' image publication, ' + scenario, t => {
      const { status, error, commands, summary, account: output } = exercise(t, worker, scenario);
      const success = ['new', 'existing'].includes(scenario);
      assert.equal(status === 0, success, error);
      assert.equal(summary.trim(), success ? [worker.repository, 'standalone-' + sha, digest].join(' ') : '');
      const pushes = commands.split('\n').filter(line => line.startsWith('push '));
      const standalone = 'push ' + registry + '/' + worker.repository + ':standalone-' + sha;
      assert.deepEqual(pushes, ['new', 'digest', 'after-push'].includes(scenario) ? [standalone] : []);
      if (['checkout', 'role', 'sha', 'managed-tag', 'mutable'].includes(scenario)) assert.equal(commands, '');
      if (['source', 'stale'].includes(scenario)) {
        assert.match(commands, /^compare /m);
        assert.doesNotMatch(commands, /^run /m);
        assert.equal(/^build /m.test(commands), scenario === 'source');
      }
      if (!success) return;
      assert.equal(output.trim(), 'account=' + account);
      assert.equal(/^build /m.test(commands), scenario === 'new');
      const image = registry + '/' + worker.repository + '@' + digest;
      assert.ok(commands.includes('pull --platform linux/amd64 ' + image));
      const comparisons = commands.split('\n').filter(line => line.startsWith('compare '));
      assert.equal(comparisons.length, scenario === 'new' ? 2 : 1);
      assert.equal(comparisons.at(-1), 'compare ' + image);
      if (scenario === 'new') {
        assert.equal(comparisons[0], 'compare ' + worker.repository + ':standalone-' + sha);
      }
      const tests = commands.split('\n').filter(line => line.startsWith('run ') && line.includes('--test '));
      assert.equal(tests.length, scenario === 'new' ? 2 : 1);
      assert.ok(tests.at(-1).includes(image));
      assert.ok(tests.every(line => line.includes(worker.directory.startsWith('apps/') ? '--import tsx --test src/*.test.ts' : '--test workers/group-telemetry/*.test.mjs')));
    });
  }
}
