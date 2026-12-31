# Discord Gateway Service

## Personal message command

Production activation and its website extraction repair are recorded in the
[activation checkpoint](./discord-personal-intake-activation.md).

The personal message entry uses this same Gateway connection and intake service
credential. It adds the global message command `Add event`, supporting user
installation in guilds, bot DMs, other DMs and group DMs. Existing `/vrdex`
management commands remain guild-only and require Manage Server. No additional
gateway intents or channel permissions are needed for a selected message.

This feature's implementation does not establish that user installation or its
command has been activated on the live app. Before activation, check the app's
current installation settings and command registration. Enable User Install with
`applications.commands` only, preserving Guild Install and existing permissions.
Keep the HTTP Interactions Endpoint URL unset for this Gateway-first app.
Record the portal setting and application identity in the operator handoff, since
it is not managed by the existing Terraform. Do not collect actual private messages
as an installation test without the user's authorization.

The gateway calls `POST /discord-intake/selected-message` through the existing
`DISCORD_INTAKE_SECRET` and `VRDEX_DISCORD_INTAKE_ENABLED` gate. Convex's existing
`SITE_URL` builds the private website link; the gateway needs no new environment
variable. Unlinked selections retain no source text and link to the existing
Discord verification flow, which requires verified email and `identify guilds`.
The user returns to Discord and invokes the command again after linking.

Personal message preparation runs on the website, so its production environment
also needs `VRDEX_EVENT_INTAKE_AI_ENABLED=true` and the existing `OPENAI_API_KEY`.
The Vercel Terraform stack manages the non-secret flag. Redeploy the web app
after changing it; Convex flags alone do not enable this adapter.

The draft opens the existing intake editor. A single supported poster is selected
by default; multiple posters require a choice. The website prepares private bytes
and tentative extraction with a five-minute version-bound lease. Failed or expired
preparation can be retried or continued through manual editing. Discord interaction
tokens do not determine draft lifetime. Replies and logs never echo message content
or signed URLs. Source edits/deletions do not synchronize automatically.

Activation requires the reviewed command-registration diff and separately approved
provider/deployment actions. `register-commands` replaces the global command list,
so confirm both `vrdexCommand` and `personalEventCommand` are present before running
it. Test only owned fixtures in a guild without bot membership, a DM and a group
DM, including denied public external-app replies, on desktop/browser, iOS and Android.
Local browser screenshots do not prove those Discord-client behaviors.

Rollback removes the personal command from registration and disables its handler
through the normal release process. Preserve `/vrdex`, announcement connectors,
the existing intake flag and saved private drafts. Do not switch off all intake to
roll back this one entry point. Saved drafts retain the documented expiry rules.

The new utility labels longer than two words requiring exact-copy review before
shipping are `Continue without poster` and `Keep current artwork`. Other new
controls use short utility labels, including `Add event`, `Link Discord`, `Review`,
`Source changed`, `New event`, `Update event`, `Select poster` and `Remove artwork`.

## Status

The gateway runs in production only. The December 14, 2026 deployment
handoff records the standalone host as the owner. The ECS service was
absent and its cluster had no tasks. Check current inventory before acting.

**Production hold.** The checked-in `production.tfvars` still declares
`enable_service = true`. An apply can recreate the retired service. BASIC
owns the hold on managed releases and manual gateway applies while the
host owns the session. The release workflow accepts changes to the service
address, including creation. The hold alone does not disable the workflow.
Verify the release setting in [operator recovery references](#operator-recovery-references).
The ECS release and bootstrap steps below apply only to a separately
approved managed deployment.

The process relays announcement messages, scheduled event changes, and `/vrdex` commands to Convex. Media controls in the checked-in runtime are ACK/routing-only; they do not enqueue Convex commands or mutate live media.

## Preparing standalone images

Keep the managed services under the production hold. Dispatch **Standalone worker images** on `main` with the full reviewed commit in `source_sha`. Use the tip of `main` at dispatch. A rerun keeps the original commit even if `main` advances. The workflow checks the dispatch commit against the checkout and builds the gateway and [collector](./group-telemetry-collector.md#automatic-releases-and-drift-detection) separately. Each job uses its existing release role with an ECR-only session policy for that repository.

Before dispatch, verify these repository variables and permissions.

- `AWS_TERRAFORM_ROLE_ARN` identifies the destination account. The workflow reads the account number from the ARN. It never assumes the Terraform role.
- `AWS_DISCORD_GATEWAY_RELEASE_ROLE_ARN` and `AWS_GROUP_TELEMETRY_RELEASE_ROLE_ARN` must name the corresponding `<repository>-release` roles in that account. Both must trust this repository's main branch through GitHub OIDC.
- Check that each ECR repository in `us-east-1` has immutable tags. Each role needs `ecr:GetAuthorizationToken`, plus `ecr:DescribeRepositories`, `ecr:BatchGetImage`, `ecr:GetDownloadUrlForLayer`, `ecr:BatchCheckLayerAvailability`, `ecr:InitiateLayerUpload`, `ecr:UploadLayerPart`, `ecr:CompleteLayerUpload` and `ecr:PutImage` on its own repository. The session policy can only narrow existing grants. On access denial, stop and verify the role and repository before retrying.
- Verify the host can pull the digest before stopping a worker. Image publishing does not grant the host registry access.

Before running an image, the job compares its packaged source and tests with the checkout using a stopped container. For the gateway it also compares the package manifest and TypeScript configuration. This checks the worker files, leaving dependency and base image verification separate. The job runs offline tests and checks that the default command rejects missing configuration before publishing a new immutable `standalone-<full SHA>` tag. It pulls by digest and repeats those checks. A retry reuses the standalone tag and repeats verification. Managed releases use separate `git-<full SHA>` tags, so they cannot reuse a failed standalone build. If verification fails, investigate before preparing a new commit. Do not replace an existing tag.

Record both successful job summaries and the previous digests for rollback. Publishing an image leaves the host untouched. Confirm the compatible production backend and follow the [replacement procedure](#before-replacing-a-gateway) before starting a gateway.

## Runtime

`apps/discord-gateway` is a dedicated long-running Discord Gateway adapter for VRDex media controls and Discord announcement intake. It uses `discord.js` v14 on Node 24 and requests the `Guilds`, `GuildMessages`, `MessageContent`, and `GuildScheduledEvents` intents. `MessageContent` is privileged, and BASIC approved it for this design. Verification is not needed under 100 servers.

The service is intentionally Gateway-first. Do not configure a Discord HTTP Interactions Endpoint URL for this app while interactions are delivered through Gateway events.

The runtime entrypoint acknowledges interactions quickly and keeps provider mutation out of the package:

- It does not create or update Discord applications.
- It does not mutate guild state.
- It does not register commands at startup; `pnpm --filter @vrdex/discord-gateway register-commands` is the separate step that does.

The Terraform configuration supports a single Fargate task (256 CPU, 512 MiB) in cluster and service `vrdex-discord-gateway` when enabled. The following describes that configuration only. A standalone host uses the operator recovery procedure below.

- It sits in the collector's NAT-routed subnet `vrdex-group-telemetry-egress` with security group `vrdex-discord-gateway-egress` (outbound 443 only, no ingress, no public IP).
- Logs go to `/aws/ecs/vrdex-discord-gateway`, kept for 30 days.
- Deploys stop the old task before starting the new one, so two gateway connections never overlap. Posts made during that gap of a minute or two are relayed by the catch-up on start, described under Announcement Intake.

## Announcement Intake

- The gateway looks up `discord_announcements` imports by channel. It shares concurrent lookups and caches the result for 60 seconds. A channel command clears that entry, including any lookup still in flight. Creates, edits, deletes and bulk deletes use the same binding. Convex rechecks the current binding on delivery and ignores identical content and attachments, stale revisions and repeat deletes.
- The gateway ignores known bot and system posts, including single and bulk deletes. It relays only image attachments. If a new post has no text or accepted image, Convex ignores it without restarting the author's quiet window. A live or recovered edit can still clear a known post. Cleared posts contribute no text, time or source URL to extraction. Empty batches skip extraction.
- An uncached delete can carry just a message ID. Convex clears known posts regardless of the history cursor. If a live clear or delete beats the original post, Convex keeps an anonymous marker only within the current activation and ahead of the last completed page. This blocks a stale copy in transit. A newer edit can add text or an image after a clear. Deletes are final. Behind the cursor, Convex ignores delayed creates and deletes of unseen posts. The five-minute recovery sweep removes up to 100 anonymous markers per pass after six hours, even on a quiet channel. Deleted source posts with a known author keep their normal guard records.
- On ready, shard resume and every two minutes while connected, the gateway requests active announcement imports from Convex using `GET /discord-intake/connectors?history=cursor`. Ready and resume force a history read, even if another sweep must finish first. Overlapping timer ticks share one sweep. A sweep lasting two minutes logs `discord_gateway_catch_up_slow` once.
- After reaching the end of history, the gateway skips Discord reads and leaves the live lookup cache intact while the channel and cursor match and Discord's cached channel shows no newer post. It rechecks history after 20 minutes even if the cache never changes. A newer message, missing channel cache, changed cursor, failed read, rejected checkpoint or unfinished backlog triggers a read on the next sweep. The cached ID never advances the cursor.
- Each channel starts after its last completed history page, initially just before activation. Before fetching history the gateway clears the live lookup so a cached miss from before a website connection cannot hide an edit or delete during recovery. A sweep reads up to five 100-message pages per channel in ascending ID order. A later sweep continues the backlog. Recovered posts separated by more than the quiet window are processed in separate runs using their original Discord change times. A history page held for an hour expires without a checkpoint. The gateway fetches it again before relaying any remaining posts, well inside the deletion guard window.
- After 20 extraction starts in one UTC day, the connector pauses until midnight UTC. Accepted posts stay queued, including any interrupted during extraction. The gateway still forwards edits, deletes and bulk deletes so a queued post can be corrected or withdrawn. New posts wait for the next history sweep after the pause. The worker checks the latest saved content, permissions and publication mode when it claims a batch.
- The midnight reset, the Integrations Resume button and reconnecting with the same account preserve the activation and completed history page during a daily pause. Resume keeps the original authority and daily count. Turning import off, disconnecting or losing authority stops processing. Reactivating after any of those changes or reconnecting under a different account starts a fresh window.
- The gateway submits a page to `POST /discord-intake/checkpoint` only after every eligible relay succeeded. Convex requires the intake bearer, the active import and the exact previous cursor. A live delivery never advances history. Failures leave the page for a later sweep, and duplicates are safe. Message history cannot reconstruct a deleted post or guarantee recovery of an edit to a post behind the cursor. Gateway events still carry edits and deletes.
- `GUILD_SCHEDULED_EVENT_CREATE`, `GUILD_SCHEDULED_EVENT_UPDATE`, and `GUILD_SCHEDULED_EVENT_DELETE` dispatches are relayed exactly as received for guilds with an active `import` or `bidirectional` `discord_scheduled_events` connector, looked up per guild and cached for 60 seconds. Creates authored by the bot are dropped, because the export writes that link itself. A relay failure logs one JSON line and is not retried. This path never writes to Discord.
- `/vrdex connect`, `/vrdex disconnect`, and `/vrdex status` need Manage Server by default. `pnpm --filter @vrdex/discord-gateway register-commands` registers them globally through `DISCORD_APPLICATION_ID` and `DISCORD_BOT_TOKEN`. Rerun it when the command tree changes.
- The runtime posts a heartbeat to Convex every minute while its Discord session is ready, so a dropped session stops the beat. Heartbeat failures log one JSON line and never stop the process.
- A failed interaction handler and a Discord client error each log one JSON line and never stop the process.
- Each failure logs one JSON line. It may carry a message ID, a connector ID, an HTTP status, and a Discord numeric error code. Logs never carry the bot token, the intake secret, URLs, or message content.

### Verify announcement delivery

1. Deploy the Convex schema, HTTP handler and intake functions before replacing the single gateway process. With an older backend, live delivery continues but history recovery waits for `readAfter`. A live `lastMessageId` cannot track progress through ignored posts. The gateway uses the existing bearer and Discord permissions. Keep the current hosting model and the [cutover hold](#status) in effect.
   - The first authenticated history request initializes up to 50 older active imports. Both `GET /discord-intake/connectors?history=cursor` and the older unfiltered request support initialization. Further sweeps pick up the rest. A live delivery, pending claim or settings change can initialize an import first. No manual data edit is required.
   - Check that an older import starts no earlier than 24 hours before initialization or its last configuration change, whichever is later. For automatic imports, posts created before initialization go to review. Verify that a second sweep keeps the same starting point until a page succeeds. Initialization never advances a completed page.
   - Upgrade both Convex and the gateway for edits and withdrawals during a daily pause. A channel lookup then returns `state: "paused"` and `revisionsOnly: true` for that pause. The unfiltered history sweep omits it. An older gateway can miss these changes even if Convex has been updated.
2. In the club's Integrations page select the correct category and channel. The bot needs View Channel and Read Message History. Use Hold for review in an authorized test channel. Check the private `/vrdex status` reply for the expected community and mode.
3. With the channel owner's permission, use one original human-authored event post and edit its time within the quiet window. After the last edit, allow the configured quiet window (two minutes by default) and processing time. Recovery normally adds up to one sweep interval. If Discord's cached channel also missed the post, allow for the 20-minute recheck. Check for a single In review draft in the connector owner's account. No public event should exist yet.
4. Test Publish automatically only in a channel approved for publishing. A complete new event should produce one Published link, and a repeated delivery must leave one listing. Check the public link and local times while signed out. Conflicts and incomplete details can still require review.
5. Compare the latest import in Integrations with the heartbeat under [Alarms](#alarms). The heartbeat establishes a live Gateway session. It does not prove a particular channel delivered an announcement. The offline delivery tests substitute Discord history, the poster storage service and the extraction response. They exercise the gateway relay, Convex processing and public query.

## Shared Media Command Routing

Discord controls route to the existing Convex media command model:

- `start` maps to `start_program`.
- `stop` maps to `stop_program`.
- `hold` maps to `switch_hold`.
- `next` maps to `next_slot`.
- `previous` maps to `previous_slot`.
- `source` maps to `switch_source` with `targetSourceKey` from a select menu.
- `fallback` maps to `force_direct_link_fallback` with submitted public fallback links.
- `publish_watch_link` maps to `publish_current_public_watch_link`.
- `refresh` updates the Discord panel and does not enqueue a media command.

Component `custom_id` values use compact routing hints in the form `vrdex:mc:<action>:<eventId>:r<revision>`. They are limited to Discord's 100-character `custom_id` cap and must not be treated as trusted authorization state.

## ACK And Stale Panel Behavior

Buttons and selects should immediately use `deferUpdate()` only when the server has loaded the current panel revision and verified that the component is current. Slash commands and modal submissions should immediately use ephemeral deferred replies.

If a component carries an old panel revision, or the runtime cannot verify freshness, the bot should send an ephemeral warning and avoid enqueueing a media command. Operators must refresh the panel before sending live controls from stale Discord components.

Dangerous live actions such as `stop` and `fallback` are marked confirmation-gated in the routing layer and do not expose an enqueueable command until confirmation succeeds. The first implementation records the routing contract; the confirmation UI and Convex enqueue call are follow-on integration work.

## Operator recovery references

The gateway starts with the bot token, intake secret and Convex site URL.
Command registration and the Convex invite link still read their own copies
of `DISCORD_APPLICATION_ID`. Leave both copies in place.

Use `scripts/discord-gateway-recovery.mjs` only for a standalone host.
It checks offline metadata and returns references for the private operator's
reader. It has no cloud client or launch hook. Omit `parameters` to keep all
three Secrets Manager references. Never register the result as an ECS task
definition, change the execution role or edit Terraform as part of recovery.
ECS releases use the original Secrets Manager definition and do not manage
standalone containers. Keep the ECS service off while the host is active.

### Before replacing a gateway

1. Record whether the gateway currently runs on a standalone host, an enabled
   ECS service or neither. Record the current release setting, image digest,
   site and reference versions in the private handoff. Never record values.
2. Under the approved maintenance window, require
   `DISCORD_GATEWAY_RELEASE_ENABLED` to be disabled. If enabled, obtain
   approval to pause it first. Verify the effective variable and wait for
   any queued and running releases to finish. Block manual gateway applies
   and operator launches for the entire time a standalone gateway owns the
   session. Name the responsible operator in the handoff. If the hold cannot
   be confirmed or maintained, stop.
3. Leave retired ECS services retired. If transferring from an enabled service,
   use the approved stop procedure to scale its desired count to zero and
   wait for all tasks to stop. That change is drift. The checked-in production
   configuration sets the count to one, and a release or manual apply can
   start a second gateway.
4. Verify the rollback image and reference record before retiring a host
   gateway. With approval for that specific container, disable automatic
   restart, stop it and remove the stopped container. Leave images, volumes
   and other workers intact. If ownership or removal approval is unclear,
   stop the procedure. Collect a new, complete host inventory.

Collect fresh metadata under the hold. Stop if any inventory command fails,
returns an incomplete page or targets an uncertain account, region or host.
Use the production release account and `us-east-1`. Verify the operator
identity independently. The selector pins the target but cannot authenticate
the caller. Pass a single JSON object on stdin containing only the following
fields. The synthetic example in `tests/scripts/discord-gateway-recovery.test.mjs`
shows the projection.

| Field | Source |
| --- | --- |
| `account`, `region` | Independently confirmed target account string and region |
| `handoff` | Approved production `site` (exact HTTPS origin) and `image` (full digest-qualified URI) from the independent release record. Include `parameterVersions` only when using the encrypted pair. |
| `container` | Pinned gateway definition projected to `name`, digest-qualified `image`, `environment` (only `CONVEX_SITE_URL`) and `secrets` (name and valueFrom only) |
| `ecs` | The exact gateway service and task evidence described below |
| `hostGateways` | All matching containers on the verified recovery host, including stopped or restarting containers. Check both names and images. |
| `parameters` (opt in) | Two [DescribeParameters metadata records](https://docs.aws.amazon.com/systems-manager/latest/APIReference/API_ParameterMetadata.html), each limited to `Name`, `ARN`, `Type` and `Version` |

Keep the release record separate from the observed definition. Do not fill
the handoff from the inventory under test. For encrypted recovery, take
`handoff.parameterVersions` from the latest approved post-rotation record.
It maps `DISCORD_BOT_TOKEN` and `DISCORD_INTAKE_SECRET` to their positive
integer versions. Reject the pair if either differs from fresh metadata,
including when the observed version is newer. Stop if the record is stale,
missing or uncertain. The selector checks equality, not who made the record.

Require zero host matches. Collect the complete DescribeServices response
for the gateway, projected to `services` and `failures`. In both service states
include these two independent checks for the same dedicated cluster.

- `taskList` pairs the actual request's full `clusterArn` and explicit
  `desiredStatus` of `RUNNING` with the empty `taskArns` returned by
  [ListTasks](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_ListTasks.html).
  Do not limit the request to a service, family or container instance. Preserve
  any extra filters in the evidence so the selector rejects them.
- For `clusterReport`, project DescribeClusters to `clusters` and `failures`.
  Require no failures and exactly one active cluster. Project that record
  to `clusterArn`, `status`, `activeServicesCount`, `runningTasksCount` and
  `pendingTasksCount`. Both task counts must be zero.

For an **existing service**, require one active service in the cluster and one
matching service with no failures. Keep `clusterArn`, `serviceName`, `status`,
`desiredCount`, `runningCount` and `pendingCount`. All three service counts
must be zero.

For a **retired service**, require zero active services, an empty `services`
list and one failure with only `arn` (the exact full service ARN) and
`reason` (`MISSING`). Stop if the failure includes extra detail. Include
`serviceList` with the actual request's `clusterArn` and an empty
`serviceArns` from the complete, unfiltered ListServices response.

Keep any pagination tokens or errors so the selector rejects incomplete data.
Never substitute empty arrays for missing evidence. The selector cannot
verify the caller's inventory or prevent a concurrent start.

A failed check exits with status 1 and writes no references. The diagnostic
names a fixed group. For `json`, check that the pipe delivered one complete
JSON document. For `internal`, stop recovery and escalate the tool or I/O
failure to the operator responsible for the release. Keep the inventory and
raw errors private. For `container.name`, check that the definition is
for the gateway. For `container.image`, verify the image and its approved
digest. A `.fields` suffix means the projection has the wrong shape.
Check the original, complete inventory before correcting it. Never discard
a pagination token or error to make a check pass. For `hostGateways`, check
for stopped and restarting containers too. Never filter out a match.
Repeat step 4 for the approved container or keep recovery blocked.

The encrypted option is available only after a separately approved provisioning
step. The operator must confirm both `SecureString` parameters exist in the same
account and region, the approved private reader can resolve both pinned versions,
and rollback references are current. The ECS stack provisions neither the pair
nor access to it. Stop if any prerequisite is unconfirmed. The selector checks
metadata only and cannot grant access or validate a read.

Use the result in memory immediately before the private operator's per-reference
reader. In encrypted mode it selects only the two [versioned parameters](https://docs.aws.amazon.com/systems-manager/latest/APIReference/API_GetParameter.html)
listed below. Each reference includes the verified `arn` alongside the
`Name:Version` selector in `valueFrom`. Before a read, the private reader
must match its account, region and parameter path to that ARN and the
approved target. Require the response ARN and version to match the reference
before using the result. Stop on any mismatch or missing evidence. Keep the
approved digest and site checks. Never send plaintext values or the whole
task definition to the selector.

```powershell
$refs = $metadata | ConvertTo-Json -Depth 8 -Compress | node scripts/discord-gateway-recovery.mjs
if ($LASTEXITCODE -ne 0 -or -not $refs) { throw 'Gateway recovery blocked' }
$operatorReferences = @($refs | ConvertFrom-Json -ErrorAction Stop)
```

Hold exclusive control through startup. Abort on a failed read or changed
inventory. Confirm one connected gateway, a fresh heartbeat and a successful
relay. Record the active source and versions in the private recovery handoff.
For a standalone rollback, repeat step 4 for the replacement, including
removal of the stopped container. Repeat all checks
without `parameters` or `handoff.parameterVersions`, using the previously
approved handoff and pinned definition with current Secrets
Manager references.

### Close the recovery window

- For a standalone deployment, leave releases disabled and keep the restriction
  on manual gateway applies in the handoff. Transfer responsibility for that
  hold to the operator monitoring the heartbeat and relay. The ECS task alarm
  cannot confirm standalone health. Do not recreate a retired service.
  Reconcile a permanent standalone deployment through a separate reviewed
  infrastructure change that disables the managed service, preserves shared
  resources and checks alert coverage. Keep the hold until the reviewed plan
  and deployed inventory agree. A recovery does not authorize that apply.
- For a **temporary transfer from ECS**, repeat step 4 for the standalone
  gateway, including removal of the stopped container. Recheck both
  inventories and confirm that no gateway remains.
  Verify the pinned ECS definition still uses current Secrets Manager
  references. With separate rollout approval, restore the original service
  to one desired task and wait for exactly one running task. Check its new
  connected heartbeat and a successful relay. Before restoring releases,
  verify that the ECS task alarm is healthy and its actions are enabled.
  If actions are off, keep the hold and obtain approval to reconcile the
  alarm through the infrastructure change. Confirm a test notification
  reaches the intended operator and the reviewed plan has no alarm drift.
  Only then restore the recorded release setting and lift the apply hold.
  If verification fails, keep releases paused. Repeat the stop and inventory
  checks before attempting another recovery.

For either outcome, record whether the pair was never created, retained or
removed. If retained, name the owner, consumer, current versions and next
review date in the private handoff. BASIC remains responsible for rotation.
When the last consumer and rollback window are gone, obtain removal approval,
retire the pair and its dedicated access, then verify absence and record
the result. Until verified, treat both as retained.

## Environment

| Name | Source | Owner | Rotation |
| --- | --- | --- | --- |
| `DISCORD_BOT_TOKEN` | Secrets Manager `vrdex/discord-gateway/DISCORD_BOT_TOKEN` | BASIC | Update every active and rollback copy below |
| `DISCORD_APPLICATION_ID` | Secrets Manager `vrdex/discord-gateway/DISCORD_APPLICATION_ID` | BASIC | Changes only when the gateway moves to another Discord application |
| `DISCORD_INTAKE_SECRET` | Secrets Manager `vrdex/discord-gateway/DISCORD_INTAKE_SECRET` | BASIC | Update every active and rollback copy below |
| `DISCORD_BOT_TOKEN` | Optional standalone SecureString `/vrdex/discord-gateway/DISCORD_BOT_TOKEN` | BASIC | Rotate with the bot token whenever retained |
| `DISCORD_INTAKE_SECRET` | Optional standalone SecureString `/vrdex/discord-gateway/DISCORD_INTAKE_SECRET` | BASIC | Rotate with the intake secret whenever retained |
| `CONVEX_SITE_URL` | Terraform variable `convex_site_url`, from GitHub variable `GROUP_TELEMETRY_CONVEX_SITE_URL` in releases | BASIC | Not a secret. Update the GitHub variable and release |

Startup throws when `DISCORD_BOT_TOKEN`, `CONVEX_SITE_URL`, or `DISCORD_INTAKE_SECRET` is missing. ECS also refuses to start a task while any of the three secrets has no value.

After rotation, **standalone operators** must collect fresh metadata, select
the new versions, replace the container under the same exclusive window and
verify a heartbeat and relay. Restarting reuses its original environment.

**ECS-managed installations only** pick up a rotated secret by replacing the task.
Use the following command only for an enabled service with no standalone gateway.

```bash
aws ecs update-service --region us-east-1 --cluster vrdex-discord-gateway --service vrdex-discord-gateway --force-new-deployment
```

A release does not replace this step: with no image change it leaves the running task alone.

**Rotate the bot token** by resetting it in the Discord developer portal, which revokes the old value at once. Update each retained copy before replacing the active runtime.

- Secrets Manager `vrdex/discord-gateway/DISCORD_BOT_TOKEN`.
- `DISCORD_BOT_TOKEN` in GitHub environment `discord-gateway-commands`, used by command registration.
- Convex `DISCORD_BOT_TOKEN`, used by the Integrations page. It must be the same application's token.
- Parameter Store `/vrdex/discord-gateway/DISCORD_BOT_TOKEN` if retained.

**Rotate `DISCORD_INTAKE_SECRET`** in Secrets Manager, Convex and the optional
`/vrdex/discord-gateway/DISCORD_INTAKE_SECRET` parameter if retained. Replace
the active runtime with the matching value. Heartbeats and relays return 401
while the values differ. An outage longer than five minutes raises the heartbeat alert.

Future media enqueue integration should add a scoped service credential. Do not store stream keys, ingest URLs, or provider credentials in Discord messages, command payloads, logs, or ordinary event records.

## Values BASIC Provides

| Name | Where | How to generate or find it | Required |
| --- | --- | --- | --- |
| `vrdex/discord-gateway/DISCORD_BOT_TOKEN` | Secrets Manager | The production Convex `DISCORD_BOT_TOKEN`. Resetting it in the portal revokes every copy | Yes |
| `vrdex/discord-gateway/DISCORD_APPLICATION_ID` | Secrets Manager | Portal, General Information page | Yes |
| `vrdex/discord-gateway/DISCORD_INTAKE_SECRET` | Secrets Manager | `openssl rand -base64 32` | Yes |
| `/vrdex/discord-gateway/DISCORD_BOT_TOKEN` | Production Parameter Store | Current approved bot token, using the encrypted pair procedure below | Optional standalone recovery only |
| `/vrdex/discord-gateway/DISCORD_INTAKE_SECRET` | Production Parameter Store | Current approved intake secret, using the same procedure | Optional standalone recovery only |
| `DISCORD_BOT_TOKEN` | GitHub environment `discord-gateway-commands` secret | Same value as Secrets Manager | Yes, for command registration |
| `DISCORD_APPLICATION_ID` | GitHub environment `discord-gateway-commands` secret | Same value as Secrets Manager | Yes, for command registration |
| `AWS_DISCORD_GATEWAY_RELEASE_ROLE_ARN` | GitHub variable | `terraform output -raw discord_gateway_release_role_arn` in `infra/terraform/state-mgmt` | Yes |
| `DISCORD_GATEWAY_RELEASE_ENABLED` | GitHub variable | `true` for managed releases only. Keep disabled for standalone operation | Yes |
| `GROUP_TELEMETRY_CONVEX_SITE_URL` | GitHub variable | Production Convex HTTP actions origin. Shared with the collector release | Yes |
| `DISCORD_INTAKE_SECRET` | Convex production | Same value as Secrets Manager | Yes |
| `DISCORD_APPLICATION_ID` | Convex production | Same value as Secrets Manager. The Integrations page builds the bot invite from it | Yes |
| `DISCORD_BOT_TOKEN` | Convex production | The gateway application's bot token | Yes |
| `VRDEX_DISCORD_POSTER_TOKEN` | Web app first, then Convex production | `openssl rand -base64 32`. Web side is GitHub secret `TERRAFORM_DISCORD_POSTER_TOKEN`, which the Terraform workflow passes to the Vercel stack | For posters. Unset on either side, runs continue with the post text |
| `OPENAI_API_KEY` | Convex production and web production | OpenAI project API keys | Yes |
| `VRDEX_EVENT_INTAKE_AI_ENABLED` | Convex production and web production | `true` | Yes |
| `VRDEX_EVENT_INTAKE_MODEL` | Convex production | A model name | No, defaults to `gpt-6-luna` |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL` | Convex production | Langfuse project settings | No. Missing keys disable tracing |
| `VRDEX_EVENT_CONNECTORS_ENABLED` | Convex production | `true`. While it is off, runs close as `connector_inactive` | Yes |
| `VRDEX_DISCORD_INTAKE_ENABLED` | Convex production | `true`, at step 9 of the bootstrap | Yes |
| `SITE_URL` | Convex production | `https://vrdex.net`. Runs use it as the poster bridge origin | Yes |

[Convex environments](./convex-environments.md#discord-intake) describes what each Convex value does.

BASIC owns every value here. Rotation for the release settings:

- `AWS_DISCORD_GATEWAY_RELEASE_ROLE_ARN`: not a secret. It changes only if the role is recreated; rerun the `gh variable set` in step 2.
- `DISCORD_GATEWAY_RELEASE_ENABLED`: not a secret, nothing to rotate. Any value but `true` stops releases.
- `DISCORD_APPLICATION_ID` in GitHub environment `discord-gateway-commands`: changes only when the gateway moves to another Discord application. Update it with the Secrets Manager and Convex values.

With extraction off or `OPENAI_API_KEY` unset, every run fails with `extraction_unavailable`. After three failed runs in a row the `discord-intake:<connectorId>` ops alert fires. Set the extraction values before binding a channel.

A new `TERRAFORM_DISCORD_POSTER_TOKEN` reaches Vercel on the next `vercel` stack apply, and serving deployments only after the next web deploy.

### Provision or recreate the optional encrypted pair

BASIC owns both parameters. Require separate approval for the two names,
the encryption key and reader access before provisioning. In the verified
production account in `us-east-1`, use the approved private provisioning
process to create both as standard `SecureString` parameters using the
approved KMS key. Use the current values for the corresponding Secrets
Manager entries. Do not generate independent replacements. Keep values out
of shell arguments, transcripts and this tool.

For rotation, update the existing pair with the same type and approved key.
If a parameter was removed, recreate it at the exact path above and discard
all earlier version selections. Verify the resulting metadata and the private
reader's access before opting in. Leave the original references in place
for rollback. Stay on the original source if the pair is incomplete.

## Alarms

`vrdex-discord-gateway-missing-task` reads ECS `RunningTaskCount` with `Maximum` over five minutes, with missing data breaching.

- It means no running task for a whole five-minute window. Allow up to ten minutes for it to fire.
- **Standalone handoff, December 14, 2026.** BASIC owns the review. The retired service had no tasks and the ECS alarm was in `ALARM` with actions off. This observation covers that check only. Investigate later notifications, a change in service state or a missing heartbeat. Check the host signal, Discord heartbeat and an actual relay independently.
- Suggested follow-up for BASIC is December 15, 2026 or before the next gateway change, whichever comes first. Record the decision and operator in the handoff. Reconcile the task alarm with service retirement in the same infrastructure review, preserving host coverage, collector alerts, the shared topic and release failure notifications.
- A deploy's gap of a minute or two does not trip it.
- A crash-looping task that runs at all in each window does not trip it. The heartbeat alert covers that case once the Discord session stops being ready.
- It may fire once right after the service is first created, before metrics exist.
- When its actions are enabled it emails alarm and recovery through SNS topic `vrdex-group-telemetry-alerts`, the collector topic subscribed to `basic@basicbit.net`.
- That topic exists only while the collector stack is enabled. Disabling the collector stack removes the topic and leaves this alarm with no action. Every plan of this stack, release plans included, then fails at the topic lookup until the topic exists again. The heartbeat email still works.

`internal.discordIntake.checkHeartbeat` runs every five minutes.

- It emails through `notifyOps` (key `discord_gateway_heartbeat_stale`, at most once per six hours) when the newest heartbeat received is older than 300 seconds, or when none exists.
- It sends one resolved email through `resolveOps` when heartbeats return.
- It is silent while `VRDEX_DISCORD_INTAKE_ENABLED` is off.

`internal.discordIntake.sweepStalledRuns` runs every five minutes.

- A run still `running` 15 minutes after it started is closed as `stalled`. Only the sweep closes stalled runs.
- Its posts are requeued once, and it emails `discord-intake:<connectorId>`, resolved by the connector's next finished run. A retry counts against the connector's daily cap of 20 runs.
- When posts are not requeued, because the retry also stalled or the connector is off, removed or paused for another reason, it emails `discord-intake-dropped:<runId>`. Those posts need a real edit to run again.

All three Convex alerts use the [ops alert path](./convex-environments.md#ops-alerts).

## Releases

Check the [production hold](#status) before any release, apply or bootstrap.
Do not run these steps while a standalone gateway owns the session.

`.github/workflows/discord-gateway-release.yml` rolls the image. It runs on a push to `main` that touches `apps/discord-gateway/**` or the workflow file, and on dispatch, and only while `DISCORD_GATEWAY_RELEASE_ENABLED` is `true`. A change outside those paths, such as a lockfile bump, needs a dispatch:

```bash
gh workflow run discord-gateway-release.yml --ref main
```

Each run:

1. Builds and pushes the image tagged `git-` plus the commit SHA, or reuses it if already published.
2. Saves a Terraform plan and refuses it unless it changes only `aws_ecs_task_definition.gateway` and `aws_ecs_service.gateway[0]`. This check tests addresses only. It permits service creation. Unrelated drift can reject one plan without protecting the next.
3. Applies that saved plan and waits for the rollout. A circuit-breaker rollback fails the job, even though ECS reports the rollout complete, because the job compares the running task definition with the one it applied.
4. Registers slash commands in its own job after the roll, from the `discord-gateway-commands` environment, including while the service is disabled. A failed roll registers nothing.

Any failed or cancelled job emails through `vrdex-group-telemetry-alerts`: a failed roll, a plan guard refusal, a rollback, a failed registration, or a timeout.

CI validates and tests this stack and never plans or applies it. Any infrastructure change is a manual apply, which must pass the image and origin, or validation rejects the plan once `enable_service = true`. Reuse the running image so the apply does not roll it:

```bash
cd infra/terraform/discord-gateway
TASK_DEFINITION=$(aws ecs describe-services --region us-east-1 --cluster vrdex-discord-gateway --services vrdex-discord-gateway --query 'services[0].taskDefinition' --output text | tr -d '\r')
CONTAINER_IMAGE=$(aws ecs describe-task-definition --region us-east-1 --task-definition "$TASK_DEFINITION" --query 'taskDefinition.containerDefinitions[0].image' --output text | tr -d '\r')
CONVEX_SITE_URL=$(gh variable get GROUP_TELEMETRY_CONVEX_SITE_URL)
terraform apply -var-file=environments/production.tfvars -var "container_image=$CONTAINER_IMAGE" -var "convex_site_url=$CONVEX_SITE_URL"
```

## Bootstrap

BASIC runs this once, from Git Bash at the root of a `main` checkout. Before starting:

- Run `pnpm install` in that checkout.
- Have `CONVEX_DEPLOYMENT_PROD` and `CONVEX_DEPLOY_KEY_PROD` in the main checkout's `.env.local`, which `scripts/cx.ts` reads for the `prod` target.
- Sign in to `gh`, with admin access to the repository: this creates an environment and sets secrets and variables. `gh auth status` shows the account.
- Have Terraform 1.10 or later, and AWS credentials for the production account.

Export these first. Path conversion would otherwise rewrite values that start with a slash.

```bash
export MSYS_NO_PATHCONV=1 AWS_REGION=us-east-1
```

1. **Developer portal.** Confirm the production Discord application still has:
   - Bot page: **Message Content Intent** on, Presence and Server Members off.
   - Installation: guild install with scopes `bot` and `applications.commands`, and permission integer `17600776072192`. That integer is `DISCORD_BOT_PERMISSIONS` from `convex/_discordRest.ts`, the same value the Integrations invite uses. It grants seven permissions: View Channel, Send Messages, Manage Messages, Embed Links, Read Message History, Manage Events, and Create Events.
   - Interactions Endpoint URL empty.
   - A server count under 100. Above 100, message content needs Discord's verification.

2. **Release role.** Work in the checkout that holds the local state of `infra/terraform/state-mgmt`, on current `main`. Find the `vrdex.net` public zone ID: the part after `/hostedzone/` in this output.

   ```bash
   aws route53 list-hosted-zones-by-name --dns-name vrdex.net --query 'HostedZones[0].Id' --output text
   ```

   Add `enable_discord_gateway_release_permissions = true` to `infra/terraform/state-mgmt/terraform.tfvars`. If that file does not exist, create it with only this line and `route53_zone_id`; everything else defaults. Do not copy `terraform.tfvars.example`.

   ```bash
   cd infra/terraform/state-mgmt
   terraform init
   terraform plan
   ```

   Expect two additions: the role and its policy. Other changes may be pending, including a policy update on the CI role. Those are a separate decision, so read them. The targets below apply only this step.

   ```bash
   terraform apply -target='aws_iam_role.discord_gateway_release[0]' -target='aws_iam_role_policy.discord_gateway_release[0]'
   gh variable set AWS_DISCORD_GATEWAY_RELEASE_ROLE_ARN --body "$(terraform output -raw discord_gateway_release_role_arn)"
   cd ../../..
   ```

3. **Confirm the shared resources exist.** Expect exactly one subnet, and a `basic@basicbit.net` email subscription whose `SubscriptionArn` is not `PendingConfirmation`.

   ```bash
   aws ec2 describe-subnets --filters Name=tag:Name,Values=vrdex-group-telemetry-egress --query 'Subnets[].SubnetId'
   TOPIC_ARN=$(aws sns list-topics --query "Topics[?ends_with(TopicArn, ':vrdex-group-telemetry-alerts')].TopicArn | [0]" --output text | tr -d '\r')
   aws sns list-subscriptions-by-topic --topic-arn "$TOPIC_ARN"
   ```

4. **First stack apply.** With `enable_service = false`, this creates the repository, secrets, roles, network, cluster, log group, and a task definition holding the placeholder image. No image exists yet, so this is the one apply without `container_image`.

   ```bash
   cd infra/terraform/discord-gateway
   terraform init
   CONVEX_SITE_URL=$(gh variable get GROUP_TELEMETRY_CONVEX_SITE_URL)
   terraform apply -var-file=environments/production.tfvars -var "convex_site_url=$CONVEX_SITE_URL"
   cd ../../..
   ```

5. **Write secret values.** Set `APPLICATION_ID` from the portal. The bot token comes from production Convex, because a reset would revoke the copy already there. Values read by `$(...)` carry no trailing newline. See [setting secret values](./convex-environments.md#setting-secret-values-without-corrupting-them).

   Create the `discord-gateway-commands` environment first and restrict it to `main`. Only it holds the GitHub copies of these two values.

   ```bash
   gh api --method PUT repos/BASIC-BIT/VRDex/environments/discord-gateway-commands \
     --input - <<< '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
   gh api --method POST repos/BASIC-BIT/VRDex/environments/discord-gateway-commands/deployment-branch-policies -f name=main -f type=branch
   BOT_TOKEN=$(pnpm --silent cx -- prod env get DISCORD_BOT_TOKEN)
   INTAKE_SECRET=$(openssl rand -base64 32)
   aws secretsmanager put-secret-value --secret-id vrdex/discord-gateway/DISCORD_BOT_TOKEN --secret-string "$BOT_TOKEN"
   aws secretsmanager put-secret-value --secret-id vrdex/discord-gateway/DISCORD_APPLICATION_ID --secret-string "$APPLICATION_ID"
   aws secretsmanager put-secret-value --secret-id vrdex/discord-gateway/DISCORD_INTAKE_SECRET --secret-string "$INTAKE_SECRET"
   pnpm cx -- prod env set DISCORD_INTAKE_SECRET "$INTAKE_SECRET"
   pnpm cx -- prod env set DISCORD_APPLICATION_ID "$APPLICATION_ID"
   gh secret set DISCORD_BOT_TOKEN --env discord-gateway-commands --body "$BOT_TOKEN"
   gh secret set DISCORD_APPLICATION_ID --env discord-gateway-commands --body "$APPLICATION_ID"
   ```

   Then run the check under "Always verify after writing a secret" in [that section](./convex-environments.md#setting-secret-values-without-corrupting-them) for each Convex value written here. `CR` must be `0`.

6. **First release.** This pushes the first image and registers commands. There is no service yet, so the workflow reports nothing to roll. `GROUP_TELEMETRY_CONVEX_SITE_URL` must already be set.

   ```bash
   gh variable set DISCORD_GATEWAY_RELEASE_ENABLED --body true
   gh workflow run discord-gateway-release.yml --ref main
   sleep 10
   RUN_ID=$(gh run list --workflow discord-gateway-release.yml --event workflow_dispatch --limit 1 --json databaseId --jq '.[0].databaseId')
   gh run watch "$RUN_ID" --exit-status
   aws ecs describe-task-definition --task-definition vrdex-discord-gateway --query 'taskDefinition.containerDefinitions[0].image' --output text
   ```

   Do not move on until the run succeeds and the image ends in `@sha256:` plus 64 hex characters. `:bootstrap-placeholder` means the release did not apply. Once the enable PR in step 8 has merged, a re-dispatched release fails the plan guard, so revert that PR, or read the digest from `aws ecr describe-images --repository-name vrdex-discord-gateway` and join it to `terraform output -raw repository_url` with `@` for step 10.

7. **Set extraction and poster values.** Set these before any channel is bound; see [Values BASIC Provides](#values-basic-provides). Set `OPENAI_KEY` to the OpenAI key and `POSTER_TOKEN` to the output of `openssl rand -base64 32`, and write `POSTER_TOKEN` to the web app first: store it as GitHub secret `TERRAFORM_DISCORD_POSTER_TOKEN`, then dispatch the Terraform workflow for the `vercel` stack with apply, and redeploy the web app so serving deployments read it. The first Convex command must print `https://vrdex.net`, the poster bridge origin.

   ```bash
   gh secret set TERRAFORM_DISCORD_POSTER_TOKEN --body "$POSTER_TOKEN"
   gh workflow run terraform.yml --ref main -f stack=vercel -f apply=true
   pnpm --silent cx -- prod env get SITE_URL
   pnpm cx -- prod env set OPENAI_API_KEY "$OPENAI_KEY"
   pnpm cx -- prod env set VRDEX_EVENT_INTAKE_AI_ENABLED true
   pnpm cx -- prod env set VRDEX_EVENT_CONNECTORS_ENABLED true
   pnpm cx -- prod env set VRDEX_DISCORD_POSTER_TOKEN "$POSTER_TOKEN"
   ```

   Then run the same check for each Convex value written here. `CR` must be `0`.

8. **Enable the service in git.** Open a PR setting `enable_service = true` in `infra/terraform/discord-gateway/environments/production.tfvars` and merge it. A release that runs before step 10 fails at the plan guard, because the plan would create the service and its alarm.

9. **Turn on intake.** Do this immediately before step 10. While the flag is off the gateway's connector lookups answer 503, so every guild message would log a failed lookup.

   ```bash
   pnpm cx -- prod env set VRDEX_DISCORD_INTAKE_ENABLED true
   ```

   With the flag on and no gateway yet, `checkHeartbeat` usually emails one stale alert within five minutes, then one resolved email once heartbeats arrive. That pair is expected and proves the email path. If the first heartbeat lands before the next check, no pair arrives at all. Keep this step and step 10 close together.

   The flag is global: it reveals the Integrations connect flow to every community.

10. **Create the service.** This also creates the running-task alarm, which may send the alarm and OK email pair described under [Alarms](#alarms). Run it from an updated `main`, so the merged tfvars apply. The image is the one step 6 released. Check the plan for a task definition replacement: with the image unchanged it means `linuxParameters` shows a perpetual diff, and every manual apply then rolls the task.

    ```bash
    cd infra/terraform/discord-gateway
    CONTAINER_IMAGE=$(aws ecs describe-task-definition --task-definition vrdex-discord-gateway --query 'taskDefinition.containerDefinitions[0].image' --output text | tr -d '\r')
    CONVEX_SITE_URL=$(gh variable get GROUP_TELEMETRY_CONVEX_SITE_URL)
    terraform apply -var-file=environments/production.tfvars -var "container_image=$CONTAINER_IMAGE" -var "convex_site_url=$CONVEX_SITE_URL"
    aws ecs wait services-stable --cluster vrdex-discord-gateway --services vrdex-discord-gateway
    cd ../../..
    ```

11. **Confirm a heartbeat.** One should land within two minutes of the task running. Check that `receivedAt` is recent, and read the logs if no row appears.

    ```bash
    pnpm cx -- prod data discordGatewayHeartbeats
    aws logs tail /aws/ecs/vrdex-discord-gateway --since 10m
    ```

## Rollout

The first binding is BASIC's own community, in `hold` mode, moving to `autopublish` after a week of clean runs.

## Local Control Demo

Use the local demo before provider setup to inspect the route-to-command contract and public media state projection:

```powershell
pnpm proof:restream:control
```

The demo writes `artifacts/restream-control-demo/<timestamp>/report.html` and `control-demo-summary.json`. It simulates fresh Discord controls, stale-panel rejection, confirmation-gated stop behavior, sanitized media commands, and public-safe state snapshots. It does not connect to Discord, enqueue Convex commands, or mutate event records.
