import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function check(condition) {
  if (!condition) throw new Error("Invalid gateway metadata or unconfirmed stop");
}

function fields(value, required, optional = []) {
  check(value && typeof value === "object" && !Array.isArray(value));
  check(required.every(key => Object.hasOwn(value, key)));
  check(Object.keys(value).every(key => required.includes(key) || optional.includes(key)));
}

function empty(value) {
  return Array.isArray(value) && value.length === 0;
}

function checkEcs(ecs, scope, family) {
  const cluster = `arn:aws:ecs:${scope}:cluster/${family}`;
  const retired = empty(ecs?.services);
  fields(ecs, ["services", "failures", "clusterReport", "taskList", ...(retired ? ["serviceList"] : [])]);

  // Require the whole-cluster request and the response, including the desired
  // status. A bare empty task list could describe a different cluster or STOPPED tasks.
  const { clusterReport, taskList } = ecs;
  fields(taskList, ["clusterArn", "desiredStatus", "taskArns"]);
  check(taskList.clusterArn === cluster && taskList.desiredStatus === "RUNNING" && empty(taskList.taskArns));
  fields(clusterReport, ["clusters", "failures"]);
  check(empty(clusterReport.failures) && Array.isArray(clusterReport.clusters) && clusterReport.clusters.length === 1);
  const [record] = clusterReport.clusters;
  fields(record, ["clusterArn", "status", "activeServicesCount", "runningTasksCount", "pendingTasksCount"]);
  check(record.clusterArn === cluster && record.status === "ACTIVE");
  check(record.activeServicesCount === (retired ? 0 : 1) && record.runningTasksCount === 0 && record.pendingTasksCount === 0);

  if (!retired) {
    check(empty(ecs.failures) && Array.isArray(ecs.services) && ecs.services.length === 1);
    const [service] = ecs.services;
    fields(service, ["clusterArn", "serviceName", "status", "desiredCount", "runningCount", "pendingCount"]);
    check(service.clusterArn === cluster && service.serviceName === family);
    check(service.status === "ACTIVE");
    check(service.desiredCount === 0 && service.runningCount === 0 && service.pendingCount === 0);
    return;
  }

  check(Array.isArray(ecs.failures) && ecs.failures.length === 1);
  const [missing] = ecs.failures;
  fields(missing, ["arn", "reason"]);
  check(missing.arn === `arn:aws:ecs:${scope}:service/${family}/${family}` && missing.reason === "MISSING");
  fields(ecs.serviceList, ["clusterArn", "serviceArns"]);
  check(ecs.serviceList.clusterArn === cluster && empty(ecs.serviceList.serviceArns));
}

// Standalone operator input only. Never register these references with ECS.
export function selectGatewayReferences(input) {
  const names = ["DISCORD_BOT_TOKEN", "DISCORD_INTAKE_SECRET"];
  const family = "vrdex-discord-gateway";
  const folder = "vrdex/discord-gateway/";

  // Reject typos, incomplete projections and unexpected fields (including secret values).
  fields(input, ["account", "region", "container", "ecs", "hostGateways"], ["parameters"]);
  const { account, region, container, ecs, hostGateways } = input;
  // Pin the production release target independently of the operator's inventory.
  check(region === "us-east-1" && account === "079358094174");
  const scope = `${region}:${account}`;

  check(empty(hostGateways));
  checkEcs(ecs, scope, family);

  fields(container, ["name", "image", "environment", "secrets"]);
  const prefix = `${account}.dkr.ecr.${region}.amazonaws.com/${family}@sha256:`;
  check(container.name === "gateway" && typeof container.image === "string");
  check(container.image.startsWith(prefix) && /^[a-f0-9]{64}$/.test(container.image.slice(prefix.length)));
  check(Array.isArray(container.environment) && container.environment.length === 1);
  const [site] = container.environment;
  fields(site, ["name", "value"]);
  check(site.name === "CONVEX_SITE_URL" && typeof site.value === "string" && /^https:\/\/[a-z0-9-]+\.convex\.site$/.test(site.value));

  const legacy = new Set(["DISCORD_APPLICATION_ID", ...names]);
  check(Array.isArray(container.secrets) && container.secrets.length === legacy.size);
  for (const secret of container.secrets) {
    fields(secret, ["name", "valueFrom"]);
    check(legacy.delete(secret.name));
    const base = `arn:aws:secretsmanager:${scope}:secret:${folder}${secret.name}-`;
    check(typeof secret.valueFrom === "string" && secret.valueFrom.startsWith(base));
    check(/^[a-zA-Z0-9]{6}$/.test(secret.valueFrom.slice(base.length)));
  }
  if (!Object.hasOwn(input, "parameters")) return container.secrets.map(({ name, valueFrom }) => ({ name, valueFrom }));

  const { parameters } = input;
  check(Array.isArray(parameters) && parameters.length === names.length);
  return names.map(name => {
    const path = `/${folder}${name}`;
    const param = parameters.find(entry => entry?.Name === path);
    fields(param, ["Name", "Type", "ARN", "Version"]);
    check(param.Type === "SecureString" && param.ARN === `arn:aws:ssm:${scope}:parameter${path}`);
    check(Number.isSafeInteger(param.Version) && param.Version > 0);
    return { name, valueFrom: `${param.Name}:${param.Version}` };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const refs = selectGatewayReferences(JSON.parse(readFileSync(0, "utf8")));
    process.stdout.write(JSON.stringify(refs) + "\n");
  } catch {
    // JSON parser messages can include rejected input. Emit no partial plan.
    console.error("Gateway recovery blocked. Check the metadata and confirm the gateway is stopped.");
    process.exitCode = 1;
  }
}
