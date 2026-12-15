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
  const expected = input.parameters.map(({ Name, ARN, Version }, index) => ({
    name: keys[index], valueFrom: `${Name}:${Version}`, arn: ARN,
  }));
  input.parameters.reverse();
  assert.deepEqual(selectGatewayReferences(input), expected);
  assert.equal(input.container.secrets.length, 3);
});

test("observed origins and image digests must match the independent handoff in both modes", () => {
  for (const create of [fixture, encrypted]) {
    for (const [group, change] of [
      ["inventory.fields", p => delete p.handoff],
      ["container.environment", p => { p.container.environment[0].value = "https://other.convex.site"; }],
      ["container.environment", p => { p.handoff.site = "https://other.convex.site"; }],
      ["container.image", p => { p.container.image = p.container.image.replace(/a{64}$/, "b".repeat(64)); }],
      ["container.image", p => { p.handoff.image = p.container.image = "latest"; }],
      ["container.environment", p => { p.handoff.site = p.container.environment[0].value = "https://other.invalid"; }],
    ]) {
      const input = create();
      change(input);
      assert.throws(() => selectGatewayReferences(input), { message: group }, String(change));
    }
  }
});

test("require exactly the approved parameter versions by name, with no silent switch to legacy", () => {
  for (const [group, change] of [
    ["handoff.fields", p => delete p.parameters],
    ["handoff.fields", p => delete p.handoff.parameterVersions],
    ["handoff.parameterVersions.fields", p => delete p.handoff.parameterVersions.DISCORD_BOT_TOKEN],
    ["handoff.parameterVersions.fields", p => { p.handoff.parameterVersions.DISCORD_APPLICATION_ID = 1; }],
    ["parameters.version", p => { p.handoff.parameterVersions.DISCORD_BOT_TOKEN = "1"; }],
    ["parameters.version", p => { p.parameters[1].Version = 1; }],
    ["parameters.version", p => { p.parameters[0].Version = 2; }],
    ["parameters.version", p => { p.parameters[0].Version = 2; p.parameters[1].Version = 1; }],
  ]) {
    const input = encrypted();
    change(input);
    assert.throws(() => selectGatewayReferences(input), { message: group }, String(change));
  }
});

test("consistent inventory from a different release account or region cannot authorize a recovery", () => {
  for (const create of [fixture, encrypted]) {
    for (const report of [create(), retired(create)]) {
      const input = JSON.stringify(report);
      for (const [from, to] of [[region, "us-west-2"], [account, "111111111111"]]) {
        assert.throws(() => selectGatewayReferences(JSON.parse(input.replaceAll(from, to))), { message: "target" });
      }
    }
  }
});

test("unknown or competing deployments block either source", () => {
  for (const [group, change] of [
    ["inventory.fields", p => delete p.hostGateways],
    ["hostGateways", p => p.hostGateways.push("restarting")],
    ["hostGateways", p => p.hostGateways.push("stopped")],
    ["ecs.service", p => p.ecs.failures.push({ reason: "MISSING" })],
    ["ecs.fields", p => p.ecs.services.pop()],
    ["ecs.service", p => p.ecs.services.push(p.ecs.services[0])],
    ["ecs.service", p => { p.ecs.services[0].clusterArn += "-other"; }],
    ["ecs.service", p => { p.ecs.services[0].serviceName = "other"; }],
    ["ecs.service", p => { p.ecs.services[0].status = "DRAINING"; }],
    ["ecs.service", p => { p.ecs.services[0].status = "INACTIVE"; }],
    ["ecs.service", p => { p.ecs.services[0].runningCount = 1; }],
    ["ecs.service", p => { p.ecs.services[0].desiredCount = 1; }],
    ["ecs.service", p => { p.ecs.services[0].pendingCount = 1; }],
    ["ecs.service.fields", p => delete p.ecs.services[0].desiredCount],
    ["ecs.clusterReport", p => { p.ecs.clusterReport.clusters[0].activeServicesCount = 0; }],
    ["ecs.clusterReport", p => { p.ecs.clusterReport.clusters[0].activeServicesCount = 2; }],
    ["ecs.fields", p => { p.ecs.nextToken = "more"; }],
    ["container.image", p => { p.container.image = p.container.image.split("@")[0] + ":latest"; }],
    ["container.name", p => { p.container.name = "other"; }],
    ["container.image", p => { p.container.image = null; }],
    ["target", p => { p.account = "111111111111"; }],
    ["container.environment", p => { p.container.environment[0].value = "https://sample.convex.site\nX=value"; }],
    ["container.secrets", p => p.container.secrets.push(p.container.secrets[0])],
    ["container.secrets", p => { p.container.secrets[0].valueFrom = p.container.secrets[1].valueFrom; }],
  ]) {
    for (const create of [fixture, encrypted]) {
      const input = create();
      change(input);
      assert.throws(() => selectGatewayReferences(input), { message: group }, String(change));
    }
  }
});

test("malformed, incomplete or cross-scope parameters never fall back to legacy", () => {
  for (const [group, change] of [
    ["parameters", p => { p.parameters = null; }],
    ["parameters", p => { p.parameters = []; }],
    ["parameters", p => p.parameters.pop()],
    ["parameters.fields", p => { p.parameters[0] = p.parameters[1]; }],
    ["parameters", p => { p.parameters[1].Type = "String"; }],
    ["parameters", p => { p.parameters[1].Version = 0; }],
    ["parameters.fields", p => { p.parameters[1].Name = "/unknown"; }],
    ["parameters", p => { p.parameters[1].ARN = p.parameters[0].ARN; }],
    ["parameters", p => { p.parameters[1].ARN = p.parameters[1].ARN.replace(region, "us-west-2"); }],
    ["parameters", p => { p.parameters[1].ARN = p.parameters[1].ARN.replace(account, "111111111111"); }],
    ["parameters", p => { p.parameters[1].ARN += "\n"; }],
    ["parameters.fields", p => { p.parameters[1].Value = "must-never-echo"; }],
    ["inventory.fields", p => { p.paramters = p.parameters; delete p.parameters; }],
  ]) {
    const input = encrypted();
    change(input);
    assert.throws(() => selectGatewayReferences(input), { message: group }, String(change));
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
  for (const [group, change] of [
    ["ecs.fields", p => { delete p.ecs.taskList; p.ecs.taskArns = []; }],
    ["ecs.taskList", p => { p.ecs.taskList.clusterArn += "-other"; }],
    ["ecs.taskList.fields", p => delete p.ecs.taskList.desiredStatus],
    ["ecs.taskList", p => { p.ecs.taskList.desiredStatus = "STOPPED"; }],
    ["ecs.taskList", p => { p.ecs.taskList.desiredStatus = "PENDING"; }],
    ["ecs.taskList.fields", p => { p.ecs.taskList.serviceName = gateway; }],
    ["ecs.taskList.fields", p => { p.ecs.taskList.nextToken = "more"; }],
    ["ecs.taskList", p => p.ecs.taskList.taskArns.push("other-task")],
    ["ecs.taskList.fields", p => delete p.ecs.taskList.taskArns],
    ["ecs.fields", p => delete p.ecs.clusterReport],
    ["ecs.clusterReport", p => { p.ecs.clusterReport.clusters[0].pendingTasksCount = 1; }],
    ["ecs.clusterReport", p => { p.ecs.clusterReport.clusters[0].runningTasksCount = 1; }],
  ]) {
    for (const input of [fixture(), encrypted(), retired(), retired(encrypted)]) {
      change(input);
      assert.throws(() => selectGatewayReferences(input), { message: group }, String(change));
    }
  }
});

test("a retired service needs a corroborated empty cluster for both sources", () => {
  for (const create of [fixture, encrypted]) {
    assert.deepEqual(selectGatewayReferences(retired(create)), selectGatewayReferences(create()));
  }
});

test("bare MISSING, contradictory, partial, misdirected or busy retirement evidence blocks recovery", () => {
  for (const [group, change] of [
    ["ecs.fields", p => { p.ecs = { services: [], failures: p.ecs.failures, taskArns: [] }; }],
    ["hostGateways", p => p.hostGateways.push("running")],
    ["ecs.fields", p => p.ecs.services.push(fixture().ecs.services[0])],
    ["ecs.missing", p => p.ecs.failures.push(p.ecs.failures[0])],
    ["ecs.missing", p => p.ecs.failures.pop()],
    ["ecs.missing", p => { p.ecs.failures[0].reason = "ACCESS_DENIED"; }],
    ["ecs.missing", p => { p.ecs.failures[0].arn += "-other"; }],
    ["ecs.missing.fields", p => { p.ecs.failures[0].detail = "unknown"; }],
    ["ecs.fields", p => delete p.ecs.clusterReport],
    ["ecs.clusterReport", p => p.ecs.clusterReport.failures.push({ reason: "MISSING" })],
    ["ecs.clusterReport", p => p.ecs.clusterReport.clusters.push(p.ecs.clusterReport.clusters[0])],
    ["ecs.clusterReport", p => { p.ecs.clusterReport.clusters[0].clusterArn += "-other"; }],
    ["ecs.clusterReport", p => { p.ecs.clusterReport.clusters[0].status = "INACTIVE"; }],
    ["ecs.clusterReport", p => { p.ecs.clusterReport.clusters[0].activeServicesCount = 1; }],
    ["ecs.clusterReport", p => { p.ecs.clusterReport.clusters[0].runningTasksCount = 1; }],
    ["ecs.clusterReport", p => { p.ecs.clusterReport.clusters[0].pendingTasksCount = 1; }],
    ["ecs.clusterReport.fields", p => delete p.ecs.clusterReport.clusters[0].runningTasksCount],
    ["ecs.fields", p => delete p.ecs.serviceList],
    ["ecs.fields", p => delete p.ecs.taskList],
    ["ecs.taskList", p => { p.ecs.taskList.clusterArn += "-other"; }],
    ["ecs.serviceList", p => { p.ecs.serviceList.clusterArn += "-other"; }],
    ["ecs.serviceList.fields", p => { p.ecs.serviceList.nextToken = "more"; }],
    ["ecs.taskList.fields", p => { p.ecs.taskList.nextToken = "more"; }],
    ["ecs.serviceList", p => p.ecs.serviceList.serviceArns.push("running-service")],
    ["ecs.taskList", p => p.ecs.taskList.taskArns.push("running-task")],
  ]) {
    const input = retired(encrypted);
    change(input);
    assert.throws(() => selectGatewayReferences(input), { message: group }, String(change));
  }
});

test("the operator pipe only emits references on success and never echoes rejected input", () => {
  const run = (input, args = []) => spawnSync(process.execPath, [
    ...args,
    fileURLToPath(new URL("../../scripts/discord-gateway-recovery.mjs", import.meta.url)),
  ], { input, encoding: "utf8" });
  const success = run(JSON.stringify(encrypted()));
  assert.equal(success.status, 0);
  assert.deepEqual(JSON.parse(success.stdout), selectGatewayReferences(encrypted()));
  // Simulate a fault after parsing in the child only. Even a SyntaxError here
  // is an internal problem, not malformed input.
  const failWrite = 'process.stdout.write = () => { throw new SyntaxError("must-never-echo"); };';
  const fault = run(JSON.stringify(encrypted()), ["--import", "data:text/javascript," + encodeURIComponent(failWrite)]);
  assert.equal(fault.status, 1);
  assert.equal(fault.stdout, "");
  assert.equal(fault.stderr.trim(), "Gateway recovery blocked (internal).");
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
  const renamed = fixture();
  renamed.container.name = "must-never-echo";
  for (const [bad, reason] of [
    ['{"must-never-echo":', "json"],
    [JSON.stringify({ ...fixture(), unexpected: "must-never-echo" }), "inventory.fields"],
    [JSON.stringify(extra), "parameters.fields"],
    [JSON.stringify(busy), "ecs.taskList"],
    [JSON.stringify(stale), "parameters.version"],
    [JSON.stringify(wrongSite), "container.environment"],
    [JSON.stringify(image), "container.image"],
    [JSON.stringify(renamed), "container.name"],
    [JSON.stringify({ ...fixture(), hostGateways: ["must-never-echo"] }), "hostGateways"],
  ]) {
    const denied = run(bad);
    assert.equal(denied.status, 1);
    assert.equal(denied.stdout, "");
    assert.equal(denied.stderr.trim(), `Gateway recovery blocked (${reason}).`);
  }
});
