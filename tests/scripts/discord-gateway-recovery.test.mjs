import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { selectGatewayReferences } from "../../scripts/discord-gateway-recovery.mjs";

// The synthetic metadata must match the independently configured release scope.
const release = readFileSync(new URL("../../.github/workflows/discord-gateway-release.yml", import.meta.url), "utf8");
const releaseTarget = release.match(/--topic-arn arn:aws:sns:([\w-]+):(\d{12}):vrdex-group-telemetry-alerts/);
assert.ok(releaseTarget, "Check the gateway recovery pin against the production target in discord-gateway-release.yml");
const [, region, account] = releaseTarget;
const scope = `${region}:${account}`;
const gateway = "vrdex-discord-gateway";
const cluster = `arn:aws:ecs:${scope}:cluster/${gateway}`;
const keys = ["DISCORD_BOT_TOKEN", "DISCORD_INTAKE_SECRET"];

function fixture() {
  const image = `${account}.dkr.ecr.${region}.amazonaws.com/${gateway}@sha256:${"a".repeat(64)}`;
  const site = "https://sample.convex.site";
  return {
    account, region,
    handoff: { site, image },
    container: {
      name: "gateway",
      image,
      environment: [{ name: "CONVEX_SITE_URL", value: site }],
      secrets: ["DISCORD_APPLICATION_ID", ...keys].map(name => ({
        name, valueFrom: `arn:aws:secretsmanager:${scope}:secret:vrdex/discord-gateway/${name}-abc123`,
      })),
    },
    ecs: {
      services: [{
        clusterArn: cluster, serviceName: gateway, status: "ACTIVE",
        desiredCount: 0, runningCount: 0, pendingCount: 0,
      }],
      failures: [],
      clusterReport: {
        failures: [],
        clusters: [{
          clusterArn: cluster, status: "ACTIVE", activeServicesCount: 1,
          runningTasksCount: 0, pendingTasksCount: 0,
        }],
      },
      taskList: { clusterArn: cluster, desiredStatus: "RUNNING", taskArns: [] },
    },
    hostGateways: [],
  };
}

function encrypted() {
  const parameters = keys.map((key, index) => {
    const Name = `/vrdex/discord-gateway/${key}`;
    return { Name, ARN: `arn:aws:ssm:${scope}:parameter${Name}`, Version: index + 1, Type: "SecureString" };
  });
  const input = fixture();
  input.handoff.parameterVersions = { DISCORD_BOT_TOKEN: 1, DISCORD_INTAKE_SECRET: 2 };
  return { ...input, parameters };
}

test("default recovery preserves all three legacy references without mutating the definition", () => {
  const input = fixture();
  const original = structuredClone(input);
  assert.deepEqual(selectGatewayReferences(input), input.container.secrets);
  assert.deepEqual(input, original);
});

test("only a complete, explicit encrypted pair replaces the runtime references", () => {
  const input = encrypted();
  const expected = input.parameters.map(({ Name, Version }, index) => ({
    name: keys[index], valueFrom: `${Name}:${Version}`,
  }));
  input.parameters.reverse();
  assert.deepEqual(selectGatewayReferences(input), expected);
  assert.equal(input.container.secrets.length, 3);
});

test("observed origins and image digests must match the independent handoff in both modes", () => {
  for (const create of [fixture, encrypted]) {
    for (const change of [
      p => delete p.handoff,
      p => { p.container.environment[0].value = "https://other.convex.site"; },
      p => { p.handoff.site = "https://other.convex.site"; },
      p => { p.container.image = p.container.image.replace(/a{64}$/, "b".repeat(64)); },
      p => { p.handoff.image = p.container.image = "latest"; },
      p => { p.handoff.site = p.container.environment[0].value = "https://other.invalid"; },
    ]) {
      const input = create();
      change(input);
      assert.throws(() => selectGatewayReferences(input), String(change));
    }
  }
});

test("require exactly the approved parameter versions by name, with no silent switch to legacy", () => {
  for (const change of [
    p => delete p.parameters,
    p => delete p.handoff.parameterVersions,
    p => delete p.handoff.parameterVersions.DISCORD_BOT_TOKEN,
    p => { p.handoff.parameterVersions.DISCORD_APPLICATION_ID = 1; },
    p => { p.handoff.parameterVersions.DISCORD_BOT_TOKEN = "1"; },
    p => { p.parameters[1].Version = 1; },
    p => { p.parameters[0].Version = 2; },
    p => { p.parameters[0].Version = 2; p.parameters[1].Version = 1; },
  ]) {
    const input = encrypted();
    change(input);
    assert.throws(() => selectGatewayReferences(input), String(change));
  }
});

test("consistent inventory from a different release account or region cannot authorize a recovery", () => {
  for (const create of [fixture, encrypted]) {
    for (const report of [create(), retired(create)]) {
      const input = JSON.stringify(report);
      for (const [from, to] of [[region, "us-west-2"], [account, "111111111111"]]) {
        assert.throws(() => selectGatewayReferences(JSON.parse(input.replaceAll(from, to))));
      }
    }
  }
});

test("unknown or competing deployments block either source", () => {
  for (const change of [
    p => delete p.hostGateways,
    p => p.hostGateways.push("restarting"),
    p => p.ecs.failures.push({ reason: "MISSING" }),
    p => p.ecs.services.pop(),
    p => p.ecs.services.push(p.ecs.services[0]),
    p => { p.ecs.services[0].clusterArn += "-other"; },
    p => { p.ecs.services[0].serviceName = "other"; },
    p => { p.ecs.services[0].status = "DRAINING"; },
    p => { p.ecs.services[0].status = "INACTIVE"; },
    p => { p.ecs.services[0].runningCount = 1; },
    p => { p.ecs.services[0].desiredCount = 1; },
    p => { p.ecs.services[0].pendingCount = 1; },
    p => delete p.ecs.services[0].desiredCount,
    p => { p.ecs.clusterReport.clusters[0].activeServicesCount = 0; },
    p => { p.ecs.clusterReport.clusters[0].activeServicesCount = 2; },
    p => { p.ecs.nextToken = "more"; },
    p => { p.container.image = p.container.image.split("@")[0] + ":latest"; },
    p => { p.container.name = "other"; },
    p => { p.account = "111111111111"; },
    p => { p.container.environment[0].value = "https://sample.convex.site\nX=value"; },
    p => p.container.secrets.push(p.container.secrets[0]),
    p => { p.container.secrets[0].valueFrom = p.container.secrets[1].valueFrom; },
  ]) {
    for (const create of [fixture, encrypted]) {
      const input = create();
      change(input);
      assert.throws(() => selectGatewayReferences(input), String(change));
    }
  }
});

test("malformed, incomplete or cross-scope parameters never fall back to legacy", () => {
  for (const change of [
    p => { p.parameters = null; },
    p => { p.parameters = []; },
    p => p.parameters.pop(),
    p => { p.parameters[0] = p.parameters[1]; },
    p => { p.parameters[1].Type = "String"; },
    p => { p.parameters[1].Version = 0; },
    p => { p.parameters[1].Name = "/unknown"; },
    p => { p.parameters[1].ARN = p.parameters[0].ARN; },
    p => { p.parameters[1].ARN = p.parameters[1].ARN.replace(region, "us-west-2"); },
    p => { p.parameters[1].ARN = p.parameters[1].ARN.replace(account, "111111111111"); },
    p => { p.parameters[1].ARN += "\n"; },
    p => { p.parameters[1].Value = "must-never-echo"; },
    p => { p.paramters = p.parameters; delete p.parameters; },
  ]) {
    const input = encrypted();
    change(input);
    assert.throws(() => selectGatewayReferences(input), String(change));
  }
});

function retired(create = fixture) {
  const input = create();
  input.ecs = {
    services: [],
    failures: [{ arn: `arn:aws:ecs:${scope}:service/${gateway}/${gateway}`, reason: "MISSING" }],
    clusterReport: {
      failures: [],
      clusters: [{
        clusterArn: cluster, status: "ACTIVE", activeServicesCount: 0,
        runningTasksCount: 0, pendingTasksCount: 0,
      }],
    },
    serviceList: { clusterArn: cluster, serviceArns: [] },
    taskList: input.ecs.taskList,
  };
  return input;
}

test("both service states require a scoped active-task check and independent zero task counts", () => {
  for (const change of [
    p => { delete p.ecs.taskList; p.ecs.taskArns = []; },
    p => { p.ecs.taskList.clusterArn += "-other"; },
    p => delete p.ecs.taskList.desiredStatus,
    p => { p.ecs.taskList.desiredStatus = "STOPPED"; },
    p => { p.ecs.taskList.desiredStatus = "PENDING"; },
    p => { p.ecs.taskList.serviceName = gateway; },
    p => { p.ecs.taskList.nextToken = "more"; },
    p => p.ecs.taskList.taskArns.push("other-task"),
    p => delete p.ecs.taskList.taskArns,
    p => delete p.ecs.clusterReport,
    p => { p.ecs.clusterReport.clusters[0].pendingTasksCount = 1; },
    p => { p.ecs.clusterReport.clusters[0].runningTasksCount = 1; },
  ]) {
    for (const input of [fixture(), encrypted(), retired(), retired(encrypted)]) {
      change(input);
      assert.throws(() => selectGatewayReferences(input), String(change));
    }
  }
});

test("a retired service needs a corroborated empty cluster for both sources", () => {
  for (const create of [fixture, encrypted]) {
    assert.deepEqual(selectGatewayReferences(retired(create)), selectGatewayReferences(create()));
  }
});

test("bare MISSING, contradictory, partial, misdirected or busy retirement evidence blocks recovery", () => {
  for (const change of [
    p => { p.ecs = { services: [], failures: p.ecs.failures, taskArns: [] }; },
    p => p.hostGateways.push("running"),
    p => p.ecs.services.push(fixture().ecs.services[0]),
    p => p.ecs.failures.push(p.ecs.failures[0]),
    p => p.ecs.failures.pop(),
    p => { p.ecs.failures[0].reason = "ACCESS_DENIED"; },
    p => { p.ecs.failures[0].arn += "-other"; },
    p => { p.ecs.failures[0].detail = "unknown"; },
    p => delete p.ecs.clusterReport,
    p => p.ecs.clusterReport.failures.push({ reason: "MISSING" }),
    p => p.ecs.clusterReport.clusters.push(p.ecs.clusterReport.clusters[0]),
    p => { p.ecs.clusterReport.clusters[0].clusterArn += "-other"; },
    p => { p.ecs.clusterReport.clusters[0].status = "INACTIVE"; },
    p => { p.ecs.clusterReport.clusters[0].activeServicesCount = 1; },
    p => { p.ecs.clusterReport.clusters[0].runningTasksCount = 1; },
    p => { p.ecs.clusterReport.clusters[0].pendingTasksCount = 1; },
    p => delete p.ecs.clusterReport.clusters[0].runningTasksCount,
    p => delete p.ecs.serviceList,
    p => delete p.ecs.taskList,
    p => { p.ecs.taskList.clusterArn += "-other"; },
    p => { p.ecs.serviceList.clusterArn += "-other"; },
    p => { p.ecs.serviceList.nextToken = "more"; },
    p => { p.ecs.taskList.nextToken = "more"; },
    p => p.ecs.serviceList.serviceArns.push("running-service"),
    p => p.ecs.taskList.taskArns.push("running-task"),
  ]) {
    const input = retired(encrypted);
    change(input);
    assert.throws(() => selectGatewayReferences(input), String(change));
  }
});

test("the operator pipe only emits references on success and never echoes rejected input", () => {
  const run = input => spawnSync(process.execPath, [
    fileURLToPath(new URL("../../scripts/discord-gateway-recovery.mjs", import.meta.url)),
  ], { input, encoding: "utf8" });
  const success = run(JSON.stringify(encrypted()));
  assert.equal(success.status, 0);
  assert.deepEqual(JSON.parse(success.stdout), selectGatewayReferences(encrypted()));
  const extra = encrypted();
  extra.parameters[0].unexpected = "must-never-echo";
  const busy = fixture();
  busy.ecs.taskList.taskArns.push("must-never-echo");
  const stale = encrypted();
  stale.parameters[1].Version = 1;
  const wrongSite = fixture();
  wrongSite.handoff.site = "must-never-echo";
  const image = fixture();
  image.container.image = "must-never-echo";
  for (const [bad, reason] of [
    ['{"must-never-echo":', "input"],
    [JSON.stringify({ ...fixture(), unexpected: "must-never-echo" }), "inventory.fields"],
    [JSON.stringify(extra), "parameters.fields"],
    [JSON.stringify(busy), "ecs.taskList"],
    [JSON.stringify(stale), "parameters.version"],
    [JSON.stringify(wrongSite), "container.environment"],
    [JSON.stringify(image), "container.image"],
    [JSON.stringify({ ...fixture(), hostGateways: ["must-never-echo"] }), "hostGateways"],
  ]) {
    const denied = run(bad);
    assert.equal(denied.status, 1);
    assert.equal(denied.stdout, "");
    assert.equal(denied.stderr.trim(), `Gateway recovery blocked (${reason}).`);
  }
});
