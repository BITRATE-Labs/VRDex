# Targeted PR checks

Small changes should run the checks that cover the affected behavior. This reduces
runner work and merge time together. The complete suite remains available through
`ci:full`. Verify Media and Script Contracts can run alongside Build Web. The
PR verification report and the production Convex deploy still wait for it.

The repository CI-label owner creates `ci:full` once. To recreate it, use
`gh label create ci:full --color 5319e7 --description "Complete PR acceptance suite"`.
Label names and behavior remain defined by the checked-in selector.

## Selection

| Change | Selected browser coverage with `ci:browsers` |
| --- | --- |
| Timeline and home schedule | Home/timeline flows, home baseline and public assertions |
| Public profile surface | Profile/media-contribution flows, claim checks, public and Storybook assertions |
| Event surface | Event flows, claim checks and public assertions |
| Player | Native media acceptance, public watch assertions and Storybook |
| Stories | Storybook assertions |
| Shared UI primitives | Broad existing coverage |
| Shared, authority-sensitive or unmapped application code | Broad existing coverage |

`ci:visuals` adds the corresponding captures and image comparisons. `ci:full`
selects every existing optional job, all flows, native media, script contracts
and restream acceptance. Docs-only changes do not select browser jobs unless the
full suite is explicitly requested. Mixed changes union their affected surfaces.
Story imports retain component comparisons, including shared preference helpers.

The path map lives in `.github/scripts/ci-scopes.cjs`. Unknown application paths
remain broad. Narrowing a new surface requires a mapping and a test proving what
runs and what skips. Renames use both old and new paths in the comparison.

## Baseline and evidence

Lint, types, unit tests, docs, API/MCP verification, backend bootstrap and the web
build remain baseline checks, including the cheap web-source script contracts.
The broad script-test invocation is selected for
script, workflow, backend, package or worker changes. Native restream work is
selected for its runtime, shared dependencies and CI changes. Main retains both.

Labeled browser runs can make one call to the shared CI selector at `v1`. The selector maintainers can advance that tag
to newer compatible releases. GitHub logs the resolved commit in each run.
Luna can narrow the broad fallback for the Storybook group, the public preview
and image comparison group, or public smoke. Changes under `apps/web/`,
`convex/`, shared `packages/`, CI `scripts/`, and direct CI or analytics
inputs preserve those groups. Flow specs use the area rules below.
Run `ci:full` when complete coverage is required.

The selector uses the base branch's `.github/ci-context.md`. Configure a
repository-scoped OpenAI Decisions API key as the `CI_DECISIONS_API_KEY`
Actions secret. Recreate or rotate it in the repository's Actions settings
using a dedicated OpenAI project key. A missing key, an uncertain decision, or
a failed call retains the path-selected jobs.
The [versioned shared workflow](https://github.com/BITRATE-Labs/ci-select/blob/v1/.github/workflows/select-ci.yml)
limits the selector job to two minutes and sends changed paths, the base-branch
context file, check descriptions, and bounded diff hunks for the opted-in CI
files to the Decisions API. Eligible runs wait for the selector and waiver
planner before starting Restream Local Checks and Verify Media and Script
Contracts.
Reruns do not ask Luna for a new decision, so a failed check cannot be waived by a retry.

When the path plan selects native restream work on a same-repository PR, Luna
can waive the whole Restream Local Checks job. This also applies to unlabeled
CI changes. Changes to `.github/workflows/baseline-checks.yml` include their
bounded diff hunks so Luna can distinguish Restream changes from other jobs.
An uncertain decision, a selector failure, or missing patch evidence keeps
the path plan. Build Web accepts an explicit waiver and still requires
Restream Local Checks to succeed when it runs. `ci:full` and main pushes keep
their existing Restream coverage. Direct worker, gateway, transport, native
test, and shared dependency changes cannot waive Restream. The native CI
contract tests run in Select Visual Evidence on every run.

Verify API and MCP runs the focused web source contracts, API and MCP checks,
and Terraform relay mocks. Verify Media and Script Contracts installs FFmpeg
and runs the media relay package tests on every baseline run. It also runs the
broad script suite when selected. Build Web can run in parallel with this job.
The PR verification report, hosted candidate preview, and production Convex
deploy still require it.

Luna can waive the broad script suite on eligible PRs. The waiver requires an
explicit skip for every script area. Whole-suite eligibility still uses the
existing path rules. Luna can read bounded hunks from
the baseline workflow, scope planner, and workflow definition tests. An
uncertain or unavailable decision keeps the path plan.
The broad suite remains required for `ci:full`, main pushes, and direct
changes to scripts, workers, shared packages, backend code, infrastructure,
or broad-suite tests and fixtures. Under `.github/`, only baseline selection
and reporting files can use
the focused suite. Other workflow and automation changes keep full coverage.

The same call can narrow the broad script suite across Broadcasting, Playback &
Media Delivery, MCP & Integrations, and Build & Deploy. The script area mapping in
`.github/scripts/script-test-areas.json` lists eligible test files. A file skips only when Luna explicitly skips every assigned area and
the changed paths allow those skips. New or unmapped tests run. Direct test
changes keep all areas assigned to that test, and shared or unmapped inputs
retain full coverage. Native Restream, image promotion, the focused CI
contracts, and the separate media relay package tests keep their existing
rules. Main pushes, full runs, forks, retries, and unavailable decisions keep
the path plan. The PR report lists the script test files actually omitted.

### Playwright Data Flow

When a change selects the broad flow suite, the same call can narrow Home &
Discovery, Search, Profiles & Contributions, Events & Club Management, and
Broadcasting & Playback. This includes broad application and backend changes.
When `convex/schema.ts` changes, Luna also sees the changed schema hunks.
An incomplete patch or a combined patch over 24,000 bytes keeps all selected tests.
For example, an event edit mixed with an unfamiliar component keeps its event
tests while Luna can still decide whether Home and Search are relevant.

A file skips only if every area that owns it is eligible and explicitly skipped.
Directly edited tests, matching surface coverage and unmapped tests stay in the
suite. A focused filename filter stays intact. On broad runs, identity and
permission changes keep both club and profile flows. Shared sign-in modules,
Playwright configuration, common test helpers and the lockfile keep the full
path selection. The selector cannot waive signed-in tests or media playback.

The planner counts distinct mapped files after selection. Fewer than five use
one runner, five to eleven use two and twelve or more use three. This sets the
number of runners only. Playwright partitions the complete filtered `@flow`
list with `--shard`, including unmapped tests. Each runner has an isolated
local backend and one worker. The first shard runs any signed-in regressions
once. Media playback runs independently when selected.

The PR report checks the plan against the selection and requires evidence
from every shard and the media runner. A failed runner's diagnostic files
cannot satisfy that requirement. The report links the artifacts and lists
any skipped specs. On GitHub Actions, local data-flow shards also annotate
the failing Playwright assertion on the check. Hosted runs do not publish
these annotations.

The report validates the immutable selected-job list and records Luna skips. Selected jobs require
success and current artifacts. Checks waived by the selector appear as
SKIPPED BY LUNA. Coverage outside the path plan appears as NOT SELECTED.
Synthetic analytics runs with public smoke when the path plan enables it.
Missing, malformed or inconsistent selection fails verification.
Label removal preserves historical failures; it does not reclassify an old run.

## Validation and limits

Contract tests cover narrow timeline/profile/event/player/Storybook changes,
mixed and unknown changes, nested stories, existing tagged spec matches, full
opt-in, core selection and report handling. Push runs require no PR comparison
base. Broadcast acceptance uses the shared job selection without a second gate.
Workflow tests preserve the build/release dependency graph, auth guards and full
native checks whenever they are selected. No runtime or preview deploy credential
scope is expanded.

Observed successful full-browser PR runs before this change took about 42 and
56 minutes. Selection removes unrelated work; exact savings still need a timed
hosted run. Broad shared changes intentionally keep substantial coverage.

All local browser lanes use the backend version compatible with the installed
Convex CLI. This avoids the function-analysis mismatch observed when the CLI
bootstrapped a newer backend; backend and browser pins must be upgraded together.

The selector is a prerequisite of the core jobs that consume its scope outputs.
A selector failure intentionally withholds those jobs and deployment, rather than
silently claiming an unknown scope. Inspect the failed selector step, correct a
contract failure or rerun an infrastructure failure, then require a successful
current-head verification run before release.
