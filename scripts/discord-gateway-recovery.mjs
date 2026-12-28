import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Only code-owned group names may reach the operator. Never include an
// input field name, value or the JSON parser's diagnostic.
class InvalidInventory extends Error {}

function check(group, condition) {
  if (!condition) throw new InvalidInventory(group);
}

function fields(group, value, required, optional = []) {
  const shape = group + ".fields";
  check(shape, value && typeof value === "object" && !Array.isArray(value));
  check(shape, required.every(key => Object.hasOwn(value, key)));
  check(shape, Object.keys(value).every(key => required.includes(key) || optional.includes(key)));
}

function empty(value) {
  return Array.isArray(value) && value.length === 0;
}

function checkCluster(ecs, cluster, retired) {
  // Require the whole-cluster request and the response, including the desired
  // status. A bare empty task list could describe a different cluster or STOPPED tasks.
  const { clusterReport, taskList } = ecs;
  fields("ecs.taskList", taskList, ["clusterArn", "desiredStatus", "taskArns"]);
  check("ecs.taskList", taskList.clusterArn === cluster && taskList.desiredStatus === "RUNNING" && empty(taskList.taskArns));
  fields("ecs.clusterReport", clusterReport, ["clusters", "failures"]);
  check("ecs.clusterReport", empty(clusterReport.failures) && Array.isArray(clusterReport.clusters) && clusterReport.clusters.length === 1);
  const [record] = clusterReport.clusters;
  fields("ecs.clusterReport", record, ["clusterArn", "status", "activeServicesCount", "runningTasksCount", "pendingTasksCount"]);
  check("ecs.clusterReport", record.clusterArn === cluster && record.status === "ACTIVE");
  check("ecs.clusterReport", record.activeServicesCount === (retired ? 0 : 1) && record.runningTasksCount === 0 && record.pendingTasksCount === 0);
}

function checkStoppedService(ecs, cluster, family) {
  check("ecs.service", empty(ecs.failures) && Array.isArray(ecs.services) && ecs.services.length === 1);
  const [service] = ecs.services;
  fields("ecs.service", service, ["clusterArn", "serviceName", "status", "desiredCount", "runningCount", "pendingCount"]);
  check("ecs.service", service.clusterArn === cluster && service.serviceName === family);
  check("ecs.service", service.status === "ACTIVE");
  check("ecs.service", service.desiredCount === 0 && service.runningCount === 0 && service.pendingCount === 0);
}

function checkRetiredService(ecs, scope, family, cluster) {
  check("ecs.missing", Array.isArray(ecs.failures) && ecs.failures.length === 1);
  const [missing] = ecs.failures;
  fields("ecs.missing", missing, ["arn", "reason"]);
  check("ecs.missing", missing.arn === `arn:aws:ecs:${scope}:service/${family}/${family}` && missing.reason === "MISSING");
  fields("ecs.serviceList", ecs.serviceList, ["clusterArn", "serviceArns"]);
  check("ecs.serviceList", ecs.serviceList.clusterArn === cluster && empty(ecs.serviceList.serviceArns));
}

function checkEcs(ecs, scope, family) {
  const cluster = `arn:aws:ecs:${scope}:cluster/${family}`;
  const retired = empty(ecs?.services);
  fields("ecs", ecs, ["services", "failures", "clusterReport", "taskList", ...(retired ? ["serviceList"] : [])]);
  checkCluster(ecs, cluster, retired);
  if (retired) checkRetiredService(ecs, scope, family, cluster);
  else checkStoppedService(ecs, cluster, family);
}

// Standalone operator input only. Never register these references with ECS.
export function selectGatewayReferences(input) {
  const names = ["DISCORD_BOT_TOKEN", "DISCORD_INTAKE_SECRET"];
  const family = "vrdex-discord-gateway";
  const folder = "vrdex/discord-gateway/";

  // Reject typos, incomplete projections and unexpected fields (including secret values).
  fields("inventory", input, ["account", "region", "handoff", "container", "ecs", "hostGateways"], ["parameters"]);
  const { account, region, handoff, container, ecs, hostGateways } = input;
  const encrypted = Object.hasOwn(input, "parameters");
  // Compare the observed definition to an independent approved record, never to itself.
  fields("handoff", handoff, ["site", "image", ...(encrypted ? ["parameterVersions"] : [])]);
  // Pin the production release target independently of the operator's inventory.
  check("target", region === "us-east-1" && account === "079358094174");
  const scope = `${region}:${account}`;

  check("hostGateways", empty(hostGateways));
  checkEcs(ecs, scope, family);

  fields("container", container, ["name", "image", "environment", "secrets"]);
  const prefix = `${account}.dkr.ecr.${region}.amazonaws.com/${family}@sha256:`;
  check("container.name", container.name === "gateway");
  check("container.image", typeof container.image === "string");
  check("container.image", container.image.startsWith(prefix) && /^[a-f0-9]{64}$/.test(container.image.slice(prefix.length)));
  check("container.image", container.image === handoff.image);
  check("container.environment", Array.isArray(container.environment) && container.environment.length === 1);
  const [site] = container.environment;
  fields("container.environment", site, ["name", "value"]);
  check("container.environment", site.name === "CONVEX_SITE_URL" && typeof site.value === "string" && /^https:\/\/[a-z0-9-]+\.convex\.site$/.test(site.value));
  check("container.environment", site.value === handoff.site);

  const legacy = new Set(["DISCORD_APPLICATION_ID", ...names]);
  check("container.secrets", Array.isArray(container.secrets) && container.secrets.length === legacy.size);
  for (const secret of container.secrets) {
    fields("container.secrets", secret, ["name", "valueFrom"]);
    check("container.secrets", legacy.delete(secret.name));
    const base = `arn:aws:secretsmanager:${scope}:secret:${folder}${secret.name}-`;
    check("container.secrets", typeof secret.valueFrom === "string" && secret.valueFrom.startsWith(base));
    check("container.secrets", /^[a-zA-Z0-9]{6}$/.test(secret.valueFrom.slice(base.length)));
  }
  if (!encrypted) return container.secrets.map(({ name, valueFrom }) => ({ name, valueFrom }));

  const { parameters } = input;
  fields("handoff.parameterVersions", handoff.parameterVersions, names);
  check("parameters", Array.isArray(parameters) && parameters.length === names.length);
  return names.map(name => {
    const path = `/${folder}${name}`;
    const param = parameters.find(entry => entry?.Name === path);
    fields("parameters", param, ["Name", "Type", "ARN", "Version"]);
    check("parameters", param.Type === "SecureString" && param.ARN === `arn:aws:ssm:${scope}:parameter${path}`);
    check("parameters", Number.isSafeInteger(param.Version) && param.Version > 0);
    check("parameters.version", param.Version === handoff.parameterVersions[name]);
    return { name, valueFrom: `${param.Name}:${param.Version}`, arn: param.ARN };
  });
}

function parseInventory(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) throw new InvalidInventory("json");
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const refs = selectGatewayReferences(parseInventory(readFileSync(0, "utf8")));
    process.stdout.write(JSON.stringify(refs) + "\n");
  } catch (error) {
    const group = error instanceof InvalidInventory ? error.message : "internal";
    console.error(`Gateway recovery blocked (${group}).`);
    process.exitCode = 1;
  }
}
